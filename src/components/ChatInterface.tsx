/**
 * ChatInterface — チャットUI コアコンポーネント
 *
 * useChat（@ai-sdk/react）を廃止し、自前 fetch + ReadableStream で
 * AI SDK v7 UIMessage data stream protocol を消費する実装（T0328 Step 5）。
 *
 * 廃止理由:
 *   AI SDK v7 useChat の内部 fetch は credentials 制御が困難で、
 *   Cloudflare Access が POST /api/chat の前段で reject していた。
 *   自前 fetch で credentials: 'same-origin' を確実に指定することで解決。
 *
 * AI SDK v7 UIMessage data stream protocol（SSE 形式）:
 *   toUIMessageStreamResponse() が出力するイベント:
 *   - {"type":"text-start","id":"<id>"}             テキストブロック開始
 *   - {"type":"text-delta","id":"<id>","delta":"…"} テキストデルタ（delta フィールド）
 *   - {"type":"text-end","id":"<id>"}               テキストブロック終了
 *   - {"type":"finish"}                             メッセージ完了
 *   - {"type":"error","error":"…"}                  エラー
 *   各イベントは SSE 形式: "data: <JSON>\n\n"
 *
 * フロー:
 *   1. ユーザーがメッセージを入力して送信
 *   2. 自前 fetch で /api/chat（Pages Functions）に POST（credentials: 'same-origin'）
 *   3. Pages Functions が @xenkai-inc/llm SDK 経由で llm.xenkai.jp を呼び出し
 *   4. AI SDK data stream protocol でストリーミング応答が返る
 *   5. ReadableStream を line-by-line で消費 → messages state を更新
 *
 * エラーハンドリング（spec §4.3）:
 *   - HTTP エラーは ErrorToast で画面上部に表示
 *   - 認証エラー（401/403）は再ログイン誘導（window.location.reload）
 *
 * セッション履歴の復元（T0351 Step 4）:
 *   - mount 時、sessionId prop があれば GET /api/sessions/:id で履歴を fetch し、
 *     system 行を filter して messages state に注入する。
 *   - 404（不存在 / 他人所有）は onSessionNotFound で親に通知し新規チャットへ fallback。
 *   - 401/403 は再ログイン誘導、500・ネットワークエラーは再試行トースト（サイレント禁止）。
 *   - 送信時は直近 100 件にスライスして送る（基盤 API の messages ≤ 100 制限、INV-4）。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ModelId } from '@xenkai-inc/llm';
import { MODELS, DEFAULT_MODEL_ID, isModelId } from '@xenkai-inc/llm';
import { type ChatMessage, MessageList } from './MessageList.js';
import { saveModel } from './ModelSelector.js';
import { ErrorToast, useToast, getErrorMessage, isAuthError } from './ErrorToast.js';
import { fetchSession, ApiError } from '../lib/api.js';

// 基盤 API の messages 上限（citizen-developer-guide §6 / chat.ts W-4）。
// 復元済みセッションへの追加送信で 400 を踏まないよう、送信直前に直近 N 件へスライスする（INV-4）。
const MAX_SEND_MESSAGES = 100;

interface ChatInterfaceProps {
  sessionId: string | undefined;
  onSessionCreated?: (sessionId: string) => void;
  /** GET /api/sessions/:id が 404 を返した場合に呼ばれる（不存在 or 他人所有）。 */
  onSessionNotFound?: (sessionId: string) => void;
}

type StreamStatus = 'idle' | 'submitted' | 'streaming' | 'error';

export function ChatInterface({ sessionId, onSessionCreated, onSessionNotFound }: ChatInterfaceProps) {
  const [model, setModel] = useState<ModelId>(() => {
    try {
      const saved = localStorage.getItem('xenkai-chat-model');
      if (isModelId(saved)) return saved;
    } catch { /* ignore */ }
    return DEFAULT_MODEL_ID;
  });

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [status, setStatus] = useState<StreamStatus>('idle');
  const [inputText, setInputText] = useState('');
  // mount 時の履歴復元 fetch 中かどうか（sessionId が無ければ最初から false）
  const [isLoadingHistory, setIsLoadingHistory] = useState(() => sessionId !== undefined);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // messages を ref でも追跡（sendMessage クロージャ内で stale にならないよう）
  const messagesRef = useRef<ChatMessage[]>([]);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const { toasts, addToast, dismissToast } = useToast();

  // onSessionCreated を ref 経由で保持（fetch クロージャから参照するため）
  const onSessionCreatedRef = useRef(onSessionCreated);
  useEffect(() => {
    onSessionCreatedRef.current = onSessionCreated;
  }, [onSessionCreated]);

  // sessionId を ref 経由で保持（fetch クロージャから参照するため）
  const sessionIdRef = useRef(sessionId);
  useEffect(() => {
    sessionIdRef.current = sessionId;
  }, [sessionId]);

  // onSessionNotFound を ref 経由で保持（履歴 fetch クロージャから参照するため）
  const onSessionNotFoundRef = useRef(onSessionNotFound);
  useEffect(() => {
    onSessionNotFoundRef.current = onSessionNotFound;
  }, [onSessionNotFound]);

  // 履歴 fetch 専用の AbortController（送信用 abortControllerRef とは別管理）
  const historyAbortControllerRef = useRef<AbortController | null>(null);

  const loadHistory = useCallback((targetSessionId: string) => {
    historyAbortControllerRef.current?.abort();
    const controller = new AbortController();
    historyAbortControllerRef.current = controller;
    setIsLoadingHistory(true);

    (async () => {
      try {
        const detail = await fetchSession(targetSessionId, controller.signal);
        if (controller.signal.aborted) return;

        // system 行を filter して ChatMessage に変換（INV-4: system ロール不可）
        const restored: ChatMessage[] = detail.messages
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .map((m) => ({
            id: m.id,
            role: m.role as 'user' | 'assistant',
            content: m.content,
          }));

        setMessages(restored);
      } catch (err) {
        if (controller.signal.aborted) return;

        if (err instanceof ApiError && err.status === 404) {
          // 不存在 or 他人所有 → 新規チャットへ fallback + 通知
          onSessionNotFoundRef.current?.(targetSessionId);
          addToast({
            type: 'error',
            message: 'このチャットは見つかりませんでした。新規チャットを開始します。',
          });
          return;
        }

        if (err instanceof ApiError && isAuthError(err.status)) {
          addToast({
            type: 'error',
            message: '認証エラーが発生しました。ページを再読み込みしてログインし直してください。',
            retryLabel: '再ログイン',
            onRetry: () => window.location.reload(),
          });
          return;
        }

        // 500・ネットワークエラー等: サイレント禁止（空チャットに見える誤認を防ぐ）
        console.error('[ChatInterface] history fetch failed:', err);
        addToast({
          type: 'error',
          message: '会話履歴の読み込みに失敗しました。',
          retryLabel: '再試行',
          onRetry: () => loadHistory(targetSessionId),
        });
      } finally {
        if (!controller.signal.aborted) {
          setIsLoadingHistory(false);
        }
      }
    })();
  // addToast は useToast 内で毎回新しい参照になるため deps に含めない
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // セッション履歴の復元（mount 時 1 回のみ）。
  // App 側は ChatInterface を専用の chatKey で re-mount 制御しており、
  // 既存セッションへの切替・新規チャット開始時のみ re-mount する
  // （新規チャットの 1 通目送信で sessionId が undefined → uuid に変わる
  //  onSessionCreated 経路では re-mount しない設計。regression fix 参照）。
  // そのため依存配列を空にして「mount 時点の sessionId」だけを見ればよい
  // （sessionId prop の事後変化を追って再 fetch する必要はない）。
  useEffect(() => {
    if (sessionId === undefined) {
      setIsLoadingHistory(false);
      return;
    }
    loadHistory(sessionId);
  // mount 時（sessionId 確定時）1 回のみ実行する意図。loadHistory は再生成されないため安全。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // unmount 時、ストリーミング中の送信 fetch と履歴 fetch を中断する
  // （セッション切替で detached fetch が流れ続ける既存問題の解消）
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      historyAbortControllerRef.current?.abort();
    };
  }, []);

  const isStreaming = status === 'streaming';
  const isSubmitting = status === 'submitted' || isStreaming;

  // textarea 自動高さ調整
  const adjustTextareaHeight = useCallback(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, []);

  useEffect(() => {
    adjustTextareaHeight();
  }, [inputText, adjustTextareaHeight]);

  const sendMessage = useCallback(async (text: string) => {
    if (status === 'streaming' || status === 'submitted') return;

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: text,
    };

    // ユーザーメッセージ追加 + assistant プレースホルダー挿入
    const assistantMsgId = crypto.randomUUID();
    setMessages(prev => [
      ...prev,
      userMsg,
      { id: assistantMsgId, role: 'assistant', content: '' },
    ]);
    setStatus('submitted');
    setInputText('');

    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    // 送信時点の messages を ref から取得（stale closure 回避）
    // userMsg 追加前の状態を snapshot として使う
    const currentMessages = messagesRef.current;

    // 復元済みセッションで長大化した履歴を再送すると基盤 API の messages ≤ 100 制限（W-4）で
    // 400 になるため、直近 MAX_SEND_MESSAGES 件にスライスして送る（INV-4、AC-7）。
    const messagesToSend = [...currentMessages, userMsg].slice(-MAX_SEND_MESSAGES);

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        credentials: 'same-origin', // Cloudflare Access Cookie を確実に送信
        cache: 'no-store', // 2 回目以降のリクエストで Cookie 再送を確実化（Cloudflare Access の session refresh race condition 対策）
        headers: { 'Content-Type': 'application/json' },
        signal: abortController.signal,
        body: JSON.stringify({
          // UIMessage 互換形式（Pages Functions の convertToModelMessages で変換）
          messages: messagesToSend.map(m => ({
            id: m.id,
            role: m.role,
            parts: [{ type: 'text', text: m.content }],
          })),
          model,
          sessionId: sessionIdRef.current,
        }),
      });

      if (!response.ok) {
        const errStatus = response.status;
        const retryAfter = response.headers.get('Retry-After');

        // assistant プレースホルダー削除
        setMessages(prev => prev.filter(m => m.id !== assistantMsgId));
        setStatus('error');

        if (isAuthError(errStatus)) {
          addToast({
            type: 'error',
            message: '認証エラーが発生しました。ページを再読み込みしてログインし直してください。',
            retryLabel: '再ログイン',
            onRetry: () => window.location.reload(),
          });
        } else {
          addToast({
            type: 'error',
            message: getErrorMessage(errStatus, retryAfter ?? undefined),
            retryLabel: '再送する',
            onRetry: () => void sendMessage(text),
          });
        }
        return;
      }

      // X-Session-Id を捕捉（新規セッション作成時）
      const newSessionId = response.headers.get('X-Session-Id');
      if (newSessionId && !sessionIdRef.current && onSessionCreatedRef.current) {
        onSessionCreatedRef.current(newSessionId);
      }

      setStatus('streaming');

      if (!response.body) {
        throw new Error('Response body is null');
      }

      // AI SDK v7 UIMessage data stream protocol を ReadableStream で消費
      // SSE 形式: "data: <JSON>\n\n"
      // text-delta イベントのフィールドは delta（textDelta ではない）
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        // \n 区切りで行に分割し、末尾の未完成行は buffer に戻す（次 chunk で継続処理）
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.trim() || line.startsWith(':')) continue;

          // "data: <JSON>" から JSON 部分を抽出
          const dataMatch = /^data:\s*(.*)$/.exec(line);
          if (!dataMatch) continue;

          const dataStr = dataMatch[1].trim();
          if (dataStr === '[DONE]') continue;

          try {
            const event = JSON.parse(dataStr) as Record<string, unknown>;

            switch (event.type) {
              case 'text-delta':
                // AI SDK v7: text-delta のフィールドは "delta"（"textDelta" ではない）
                if (typeof event.delta === 'string') {
                  setMessages(prev => prev.map(m =>
                    m.id === assistantMsgId
                      ? { ...m, content: m.content + event.delta }
                      : m
                  ));
                }
                break;

              case 'error':
                // サーバーサイドエラー
                console.warn('[ChatInterface] stream error event:', event.error);
                setMessages(prev => prev.filter(m => m.id !== assistantMsgId));
                setStatus('error');
                addToast({
                  type: 'error',
                  message: typeof event.error === 'string'
                    ? event.error
                    : 'ストリーミング中にエラーが発生しました。',
                  retryLabel: '再送する',
                  onRetry: () => void sendMessage(text),
                });
                return;

              // AI SDK v7 UIMessage stream の状態遷移 event（コンテンツなし、ignore）
              case 'start':
              case 'start-step':
              case 'text-start':
              case 'text-end':
              case 'finish-step':
              case 'finish':
                break;

              default:
                // 未知の event type は無視（将来の拡張に備えて warn のみ）
                console.warn('[ChatInterface] unknown stream event type:', event.type);
                break;
            }
          } catch {
            // JSON parse 失敗（部分的な chunk）は無視
            console.warn('[ChatInterface] failed to parse SSE line:', line);
          }
        }
      }

      setStatus('idle');
      abortControllerRef.current = null;

    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        // ユーザーによる停止は正常終了
        setStatus('idle');
        return;
      }

      // ネットワークエラー等
      console.error('[ChatInterface] fetch error:', err);
      setMessages(prev => prev.filter(m => m.id !== assistantMsgId));
      setStatus('error');
      addToast({
        type: 'error',
        message: `エラーが発生しました: ${err instanceof Error ? err.message : String(err)}`,
        retryLabel: '再送する',
        onRetry: () => void sendMessage(text),
      });
    }
  // messages は messagesRef.current 経由で参照するため deps 不要
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, model, addToast]);

  const stop = useCallback(() => {
    abortControllerRef.current?.abort();
    setStatus('idle');
  }, []);

  const handleSubmit = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      const text = inputText.trim();
      if (!text || isSubmitting || isLoadingHistory) return;
      void sendMessage(text);
    },
    [inputText, isSubmitting, isLoadingHistory, sendMessage],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleSubmit();
      }
    },
    [handleSubmit],
  );

  const handleModelChange = useCallback((e: React.ChangeEvent<HTMLSelectElement>) => {
    const newModel = e.target.value as ModelId;
    saveModel(newModel);
    setModel(newModel);
  }, []);

  // 履歴復元ロード中は送信・モデル変更を disable する（AC-4）
  const isInputDisabled = isSubmitting || isLoadingHistory;

  return (
    <>
      <ErrorToast toasts={toasts} onDismiss={dismissToast} />

      <div className="chat-main">
        {isLoadingHistory ? (
          <div className="message-list message-list--empty" role="log" aria-label="チャット履歴" aria-busy="true">
            <div className="message-list__empty">
              <p className="message-list__empty-title">読み込み中...</p>
            </div>
          </div>
        ) : (
          <MessageList messages={messages} isStreaming={isStreaming} />
        )}

        <div className="chat-input-area">
          {/* モデル選択（スマホ対応のためインライン配置） */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '8px', maxWidth: '800px', margin: '0 auto 8px' }}>
            <label htmlFor="chat-model-select" style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', marginRight: '6px', alignSelf: 'center' }}>
              モデル:
            </label>
            <select
              id="chat-model-select"
              value={model}
              onChange={handleModelChange}
              disabled={isInputDisabled}
              aria-label="LLM モデルを選択"
              style={{
                fontSize: '0.8rem',
                fontFamily: 'var(--font-sans)',
                color: 'var(--color-text-primary)',
                background: 'var(--color-surface-secondary)',
                border: '1px solid var(--color-border)',
                borderRadius: '6px',
                padding: '4px 8px',
                cursor: 'pointer',
                outline: 'none',
              }}
            >
              {MODELS.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
          </div>

          <form className="chat-input-form" onSubmit={handleSubmit}>
            <textarea
              ref={inputRef}
              className="chat-input"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="メッセージを入力（Enter で送信、Shift+Enter で改行）"
              disabled={isInputDisabled}
              rows={1}
              aria-label="メッセージ入力欄"
              aria-multiline="true"
            />
            {isStreaming ? (
              <button
                type="button"
                className="chat-stop-btn"
                onClick={stop}
                aria-label="生成を停止"
              >
                停止
              </button>
            ) : (
              <button
                type="submit"
                className="chat-send-btn"
                disabled={!inputText.trim() || isInputDisabled}
                aria-label="送信"
              >
                ↑
              </button>
            )}
          </form>
        </div>
      </div>
    </>
  );
}
