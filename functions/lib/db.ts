/**
 * DB アクセス層（G1 ガードレール: 全 DB アクセスをこのファイルに集約）
 *
 * chat.xenkai.jp Pages Functions 専用の Supabase アクセスレイヤ。
 * Service Role Key はこのファイル内でのみ createClient() に渡す。
 * 他のファイルから直接 supabase.from('chat_*') を呼ぶことを禁止する。
 *
 * G2 ガードレール: 全関数で VerifiedUserEmail 引数を必須化。
 * string リテラルを直接渡すと型エラーになる（JWT 検証経路を強制）。
 *
 * セキュリティ原則:
 *   - Service Role Key は RLS を bypass する。全クエリで WHERE user_email = userEmail を必須付与。
 *   - VerifiedUserEmail は extractVerifiedEmail() を経由した時のみ生成される（G2 保証）。
 *   - insertMessages は内部で verifySessionOwner を実行してから INSERT する。
 */

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { VerifiedUserEmail } from '@xenkai-inc/cf-access';
import type { ModelId } from '@xenkai-inc/llm';

// -------------------------------------------------------------------
// 型定義
// -------------------------------------------------------------------

export interface Session {
  id: string;
  title: string;
  defaultModel: string;
  createdAt: string;
  updatedAt: string;
}

export interface SessionDetail {
  session: Session;
  messages: MessageRow[];
}

export interface MessageRow {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  createdAt: string;
}

export interface MessageInsert {
  role: 'user' | 'assistant';
  content: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
}

/**
 * Pages Functions 環境変数（G1: Service Role Key はこのファイル内のみで参照）
 */
interface DbEnv {
  SUPABASE_URL: string;
  SUPABASE_SECRET_KEY: string;
}

/**
 * Supabase エラー型
 */
export class DbError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
    this.name = 'DbError';
  }
}

// -------------------------------------------------------------------
// クライアント（モジュールレベルキャッシュ）
// -------------------------------------------------------------------

let _client: SupabaseClient | null = null;
let _clientEnvKey: string | null = null;

/**
 * Supabase クライアントを取得する（lazy initialization）
 *
 * G1 ガードレール: SUPABASE_SECRET_KEY（Service Role Key）はこの関数内でのみ参照する。
 */
function getClient(env: DbEnv): SupabaseClient {
  // W-3: Secret rotation 時に新 key で再生成されるよう SECRET_KEY 末尾6文字をキャッシュキーに含める
  const envKey = `${env.SUPABASE_URL}::${env.SUPABASE_SECRET_KEY.slice(-6)}`;
  if (_client !== null && _clientEnvKey === envKey) {
    return _client;
  }

  _client = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  _clientEnvKey = envKey;
  return _client;
}

// -------------------------------------------------------------------
// 公開 API（G2: 全関数で userEmail: VerifiedUserEmail 必須）
// -------------------------------------------------------------------

/**
 * ユーザーのチャットセッション一覧を取得する（最新 100 件）
 *
 * @param userEmail - extractVerifiedEmail() 経由で取得した VerifiedUserEmail（G2 必須）
 */
export async function getSessions(
  env: DbEnv,
  userEmail: VerifiedUserEmail,
): Promise<Session[]> {
  const supabase = getClient(env);

  const { data, error } = await supabase
    .from('chat_sessions')
    .select('id, title, default_model, created_at, updated_at')
    .eq('user_email', userEmail) // WHERE user_email = userEmail 必須
    .order('updated_at', { ascending: false })
    .limit(100);

  if (error) {
    throw new DbError(`Failed to get sessions: ${error.message}`, error.code ?? 'UNKNOWN');
  }

  return (data ?? []).map((row) => ({
    id: row.id as string,
    title: row.title as string,
    defaultModel: row.default_model as string,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  }));
}

/**
 * セッション詳細（session + messages）を取得する
 *
 * @param userEmail - extractVerifiedEmail() 経由で取得した VerifiedUserEmail（G2 必須）
 * @returns セッション詳細、見つからない場合は null
 */
export async function getSession(
  env: DbEnv,
  userEmail: VerifiedUserEmail,
  sessionId: string,
): Promise<SessionDetail | null> {
  const supabase = getClient(env);

  const { data: sessionData, error: sessionError } = await supabase
    .from('chat_sessions')
    .select('id, title, default_model, created_at, updated_at')
    .eq('id', sessionId)
    .eq('user_email', userEmail) // WHERE user_email = userEmail AND id = sessionId 必須
    .maybeSingle();

  if (sessionError) {
    throw new DbError(`Failed to get session: ${sessionError.message}`, sessionError.code ?? 'UNKNOWN');
  }

  if (!sessionData) {
    return null;
  }

  // Defense in Depth (W-2): sessionId は直前の chat_sessions SELECT で
  // user_email = userEmail AND id = sessionId の両条件で確認済み。
  // RLS が有効でない Service Role Key 環境でも前段チェックで所有権を保証している。
  const { data: messagesData, error: messagesError } = await supabase
    .from('chat_messages')
    .select('id, role, content, model, input_tokens, output_tokens, created_at')
    .eq('session_id', sessionId)
    .order('created_at', { ascending: true });

  if (messagesError) {
    throw new DbError(`Failed to get messages: ${messagesError.message}`, messagesError.code ?? 'UNKNOWN');
  }

  return {
    session: {
      id: sessionData.id as string,
      title: sessionData.title as string,
      defaultModel: sessionData.default_model as string,
      createdAt: sessionData.created_at as string,
      updatedAt: sessionData.updated_at as string,
    },
    messages: (messagesData ?? []).map((row) => ({
      id: row.id as string,
      role: row.role as 'user' | 'assistant' | 'system',
      content: row.content as string,
      model: row.model as string | null,
      inputTokens: row.input_tokens as number | null,
      outputTokens: row.output_tokens as number | null,
      createdAt: row.created_at as string,
    })),
  };
}

/**
 * 新規チャットセッションを作成する
 *
 * @param userEmail - extractVerifiedEmail() 経由で取得した VerifiedUserEmail（G2 必須）
 * @param title - セッションタイトル（省略時は 'New Chat'。後方互換のため省略可能）
 * @returns 作成されたセッション ID
 */
export async function createSession(
  env: DbEnv,
  userEmail: VerifiedUserEmail,
  model: ModelId = 'claude-sonnet-4-6',
  title = 'New Chat',
): Promise<string> {
  const supabase = getClient(env);

  const { data, error } = await supabase
    .from('chat_sessions')
    .insert({
      user_email: userEmail, // user_email 必須付与
      title,
      default_model: model,
    })
    .select('id')
    .single();

  if (error) {
    throw new DbError(`Failed to create session: ${error.message}`, error.code ?? 'UNKNOWN');
  }

  return data.id as string;
}

/**
 * セッションの updated_at とデフォルトモデルを更新する
 *
 * @param userEmail - extractVerifiedEmail() 経由で取得した VerifiedUserEmail（G2 必須）
 */
export async function touchSession(
  env: DbEnv,
  userEmail: VerifiedUserEmail,
  sessionId: string,
  model?: ModelId,
): Promise<void> {
  const supabase = getClient(env);

  const updateData: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };
  if (model) {
    updateData['default_model'] = model;
  }

  const { error } = await supabase
    .from('chat_sessions')
    .update(updateData)
    .eq('id', sessionId)
    .eq('user_email', userEmail); // WHERE user_email = userEmail AND id = sessionId 必須

  if (error) {
    // 接続エラー等: warning のみ（LLM レスポンスは返す）
    console.warn('[db] Failed to touch session:', error.message);
  }
}

/**
 * セッションを削除する（CASCADE DELETE で messages も削除）
 *
 * @param userEmail - extractVerifiedEmail() 経由で取得した VerifiedUserEmail（G2 必須）
 * @returns true: 削除成功 / false: 見つからない or 他ユーザー所有
 */
export async function deleteSession(
  env: DbEnv,
  userEmail: VerifiedUserEmail,
  sessionId: string,
): Promise<boolean> {
  const supabase = getClient(env);

  const { error, count } = await supabase
    .from('chat_sessions')
    .delete({ count: 'exact' })
    .eq('id', sessionId)
    .eq('user_email', userEmail); // WHERE user_email = userEmail AND id = sessionId 必須

  if (error) {
    throw new DbError(`Failed to delete session: ${error.message}`, error.code ?? 'UNKNOWN');
  }

  return (count ?? 0) > 0;
}

/**
 * メッセージを insert する（verifySessionOwner → INSERT）
 *
 * INSERT 前に sessionId が userEmail のものかを確認する。
 * 他ユーザーの sessionId への書き込みを防ぐ。
 *
 * @param userEmail - extractVerifiedEmail() 経由で取得した VerifiedUserEmail（G2 必須）
 * @throws DbError - sessionId が userEmail のものでない場合（403 相当）
 */
export async function insertMessages(
  env: DbEnv,
  userEmail: VerifiedUserEmail,
  sessionId: string,
  messages: MessageInsert[],
): Promise<void> {
  const supabase = getClient(env);

  // verifySessionOwner: sessionId が userEmail のものか確認
  const { data: ownerData, error: ownerError } = await supabase
    .from('chat_sessions')
    .select('id')
    .eq('id', sessionId)
    .eq('user_email', userEmail) // WHERE user_email = userEmail AND id = sessionId 必須
    .maybeSingle();

  if (ownerError) {
    throw new DbError(
      `Failed to verify session owner: ${ownerError.message}`,
      ownerError.code ?? 'UNKNOWN',
    );
  }

  if (!ownerData) {
    throw new DbError(
      `Session ${sessionId} not found or access denied for user`,
      'SESSION_ACCESS_DENIED',
    );
  }

  // INSERT
  const rows = messages.map((m) => ({
    session_id: sessionId,
    role: m.role,
    content: m.content,
    model: m.model ?? null,
    input_tokens: m.inputTokens ?? null,
    output_tokens: m.outputTokens ?? null,
  }));

  const { error: insertError } = await supabase
    .from('chat_messages')
    .insert(rows);

  if (insertError) {
    throw new DbError(
      `Failed to insert messages: ${insertError.message}`,
      insertError.code ?? 'UNKNOWN',
    );
  }
}
