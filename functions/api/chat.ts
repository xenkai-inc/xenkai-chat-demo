/**
 * POST /api/chat — Pages Functions ハンドラ
 *
 * v1.1 (R4a 実装):
 *   - extractVerifiedEmail() で VerifiedUserEmail を取得（G2 ガードレール）
 *   - SDK の sessionId 引数を削除（Worker ステートレス化）
 *   - SSE body を TransformStream で tee:
 *       出力1: フロントへ pass-through
 *       出力2: chunk parse して assistant text を組み立て、waitUntil で保存
 *   - Set-Cookie strip ロジック（v1.0 対応）は維持（ヘッダレベル処理）
 *   - Service Role Key は lib/db.ts 経由（G1 ガードレール）
 *
 * フロー:
 *   1. JWT 検証 → VerifiedUserEmail 取得
 *   2. UIMessage[] → Message[] 変換
 *   3. XenkaiLLM SDK でストリーミング呼び出し（/api/v1/messages）
 *   4. Set-Cookie を除去してヘッダ再構築
 *   5. body を TransformStream で tee
 *      - 出力1: フロントへ SSE pass-through
 *      - 出力2: AI SDK data stream を parse して assistant text 組み立て
 *   6. waitUntil で insertMessages（非同期保存、フロント読み出しと完全独立）
 */

import { convertToModelMessages, type UIMessage } from 'ai';
import { XenkaiLLM, XenkaiLLMError } from '@xenkai-inc/llm';
import { extractVerifiedEmail, AccessJwtError } from '@xenkai-inc/cf-access';
import type { ModelId, Message } from '@xenkai-inc/llm';
import { getSession, createSession, touchSession, insertMessages, DbError } from '../lib/db.js';
import type { MessageInsert } from '../lib/db.js';
import type { Env } from '../types.js';

interface ChatRequestBody {
  messages: UIMessage[];
  model?: ModelId;
  sessionId?: string;
}

/**
 * ModelMessage の content（string | Array<Part>）から text を抽出する
 */
function extractTextFromContent(content: string | Array<{ type: string; text?: string }>): string {
  if (typeof content === 'string') {
    return content;
  }
  return content
    .filter((part): part is { type: string; text: string } => part.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n');
}

/**
 * AI SDK data stream protocol から assistant text を抽出するパーサ
 *
 * AI SDK data stream の各チャンクは "0:\"text\"\n" または "e:{...}\n" 等の形式。
 * "0:" プレフィックスのテキストチャンクのみを抽出して連結する。
 */
function parseAssistantTextFromChunk(chunk: string): string {
  let result = '';
  const lines = chunk.split('\n');
  for (const line of lines) {
    // "0:\"text\"" 形式のテキストチャンク
    if (line.startsWith('0:')) {
      try {
        const jsonStr = line.slice(2); // "0:" を除去
        const parsed = JSON.parse(jsonStr);
        if (typeof parsed === 'string') {
          result += parsed;
        }
      } catch {
        // parse 失敗は無視（フロント向けの pass-through には影響しない）
      }
    }
  }
  return result;
}

export const onRequestPost: PagesFunction<Env> = async ({ request, env, waitUntil }) => {
  // JWT の存在確認（Cloudflare Access 配下なので通常は常に存在）
  const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!jwt) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // JWT 検証 → VerifiedUserEmail 取得（G2: string リテラルではなく検証済み型）
  let verifiedEmail;
  try {
    verifiedEmail = await extractVerifiedEmail(jwt, env.CF_ACCESS_TEAM_DOMAIN, env.CF_ACCESS_AUD);
  } catch (err) {
    if (err instanceof AccessJwtError) {
      console.error('[pages/api/chat] JWT verification failed:', err.code);
      switch (err.code) {
        case 'JWT_MISSING':
        case 'JWT_EXPIRED':
        case 'JWT_NOT_YET_VALID':
          return new Response(JSON.stringify({ error: 'Unauthorized' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          });
        case 'JWT_INVALID_SIGNATURE':
        case 'JWT_INVALID_AUD':
        case 'JWT_INVALID_ISS':
        case 'JWT_MALFORMED':
        case 'JWT_EMAIL_MISSING':
          return new Response(JSON.stringify({ error: 'Forbidden' }), {
            status: 403,
            headers: { 'Content-Type': 'application/json' },
          });
        default:
          return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
      }
    }
    return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // リクエストボディのパース
  let body: ChatRequestBody;
  try {
    body = await request.json() as ChatRequestBody;
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // messages バリデーション
  if (!body.messages || !Array.isArray(body.messages) || body.messages.length === 0) {
    return new Response(JSON.stringify({ error: 'messages is required' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // W-4: messages 数・長さ制限（Worker 側の MAX_CONTENT_LENGTH=32000 と揃える early rejection）
  const MAX_MESSAGES = 100;
  const MAX_CONTENT_LENGTH = 32000;

  if (body.messages.length > MAX_MESSAGES) {
    return new Response(JSON.stringify({ error: 'Too many messages' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  for (const msg of body.messages) {
    // UIMessage (ai v7) は parts 配列で構成される。text part の長さを合算してチェック
    const totalLength = (msg.parts ?? [])
      .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
      .reduce((sum, p) => sum + p.text.length, 0);
    if (totalLength > MAX_CONTENT_LENGTH) {
      return new Response(JSON.stringify({ error: 'Message content too long' }), {
        status: 413,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  // UIMessage[] → Message[] 変換
  let messages: Message[];
  try {
    const modelMessages = await convertToModelMessages(body.messages);
    messages = modelMessages
      .filter(m => m.role === 'user' || m.role === 'assistant')
      .map(m => ({
        role: m.role as 'user' | 'assistant',
        content: extractTextFromContent(m.content as string | Array<{ type: string; text?: string }>),
      }));

    if (messages.length === 0) {
      return new Response(JSON.stringify({ error: 'No valid messages after conversion' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  } catch {
    return new Response(JSON.stringify({ error: 'Failed to process messages' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // sessionId の解決（指定がなければ新規作成）
  let sessionId = body.sessionId;
  const model = body.model ?? 'claude-sonnet-4-6';

  if (sessionId) {
    // C-1: LLM 呼び出し前に所有権確認（他人の sessionId で quota 消費を防ぐ）
    try {
      const existing = await getSession(env, verifiedEmail, sessionId);
      if (!existing) {
        return new Response(JSON.stringify({ error: 'Session not found or access denied' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        });
      }
    } catch (err) {
      console.error('[pages/api/chat] Failed to verify session ownership:', err);
      return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  } else {
    try {
      sessionId = await createSession(env, verifiedEmail, model);
    } catch (err) {
      console.error('[pages/api/chat] Failed to create session:', err);
      return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  const resolvedSessionId = sessionId;

  try {
    // XenkaiLLM SDK でストリーミング呼び出し（sessionId は Worker に渡さない）
    const llm = new XenkaiLLM(request);
    const response = await llm.stream(messages, { model });

    // -------------------------------------------------------------------
    // Set-Cookie strip（v1.0 対応を維持）
    // Worker（llm.xenkai.jp）の Cloudflare Access が発行した Set-Cookie が
    // chat.xenkai.jp の CF_Authorization を上書きしてしまうため除去する
    // -------------------------------------------------------------------
    const safeHeaders = new Headers();
    response.headers.forEach((value, key) => {
      if (key.toLowerCase() !== 'set-cookie') {
        safeHeaders.set(key, value);
      }
    });

    // -------------------------------------------------------------------
    // R4a: body を TransformStream で tee
    //
    // 出力1（frontStream）: フロントへ SSE pass-through
    // 出力2（saveStream）: chunk を parse して assistant text を組み立て
    //
    // backpressure 対策:
    //   - saveStream 側は TextDecoder で decode してバッファに積む
    //   - フロント読み出しの遅延に引きずられないよう TransformStream で完全独立
    //   - waitUntil で isolate 解放後も保存を完了保証
    // -------------------------------------------------------------------
    const assistantTextBuffer: string[] = [];
    const decoder = new TextDecoder();

    const { readable: frontStream, writable: saveWritable } = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        // フロント向け: チャンクをそのまま通過させる
        controller.enqueue(chunk);

        // 保存向け: テキストを抽出してバッファに積む（非同期で独立）
        const text = decoder.decode(chunk, { stream: true });
        const assistantText = parseAssistantTextFromChunk(text);
        if (assistantText) {
          assistantTextBuffer.push(assistantText);
        }
      },
      flush(controller) {
        // W6: TextDecoder の残バイトを取り出す（マルチバイト末尾欠け対策）
        const tail = decoder.decode();
        if (tail) {
          const assistantText = parseAssistantTextFromChunk(tail);
          if (assistantText) {
            assistantTextBuffer.push(assistantText);
          }
        }
        controller.terminate();
      },
    });

    // Worker レスポンスの body を TransformStream に流し込む
    // saveWritable は pipe-through でフロントへのレスポンスと独立している
    const savePromise = (async () => {
      try {
        // response.body を TransformStream に通す
        // frontStream がフロントに返る、saveWritable 側でテキストを抽出
        if (response.body) {
          await response.body.pipeTo(saveWritable);
        }

        // ストリーム完了後に保存
        const assistantText = assistantTextBuffer.join('');

        // user メッセージ（最後の user ロール）
        const userMessages = messages.filter(m => m.role === 'user');
        const lastUserMessage = userMessages[userMessages.length - 1];

        const insertRows: MessageInsert[] = [
          ...(lastUserMessage ? [{ role: 'user' as const, content: lastUserMessage.content }] : []),
          ...(assistantText ? [{ role: 'assistant' as const, content: assistantText, model }] : []),
        ];

        if (insertRows.length > 0) {
          await touchSession(env, verifiedEmail, resolvedSessionId, model);
          await insertMessages(env, verifiedEmail, resolvedSessionId, insertRows);
        }
      } catch (err) {
        if (err instanceof DbError) {
          console.error('[pages/api/chat] DB save error (post-stream):', err.message, err.code);
        } else {
          console.warn('[pages/api/chat] Save warning (post-stream):', err);
        }
      }
    })();

    // waitUntil で isolate 解放後も保存完了を保証する（フロント読み出しと完全独立）
    waitUntil(savePromise);

    // frontStream をフロントに返す（Set-Cookie 除去済みヘッダで再構築）
    return new Response(frontStream, {
      status: response.status,
      statusText: response.statusText,
      headers: safeHeaders,
    });

  } catch (err) {
    // XenkaiLLMError: Worker からの HTTP エラーをフロントに伝搬
    if (err instanceof XenkaiLLMError) {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (err.retryAfter) {
        headers['Retry-After'] = err.retryAfter;
      }
      return new Response(JSON.stringify({ error: err.body }), {
        status: err.status,
        headers,
      });
    }

    // SDK constructor エラー（JWT 欠落等）
    if (err instanceof Error && err.message.includes('Cf-Access-Jwt-Assertion')) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    console.error('[pages/api/chat] Unexpected error:', err);
    return new Response(JSON.stringify({ error: 'Internal Server Error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
