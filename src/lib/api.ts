/**
 * Pages Functions API ラッパー
 *
 * フロントから /api/* エンドポイントを呼び出すためのユーティリティ。
 * チャット送受信（/api/chat）は自前 fetch + ReadableStream で
 * ChatInterface.tsx が直接消費するため、このファイルはセッション管理 API
 * （/api/sessions, /api/sessions/:id）のみを扱う。
 */

export interface ChatSession {
  id: string;
  title: string;
  defaultModel: string;
  createdAt: string;
  updatedAt: string;
}

export interface SessionMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  createdAt: string;
}

export interface SessionDetail {
  session: ChatSession;
  messages: SessionMessage[];
}

/**
 * HTTP エラー（status を保持し、呼び出し側で 404/401/403 等を分岐できるようにする）
 */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * セッション一覧を取得する
 * GET /api/sessions
 */
export async function fetchSessions(): Promise<ChatSession[]> {
  const response = await fetch('/api/sessions', {
    method: 'GET',
    credentials: 'same-origin',
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({ error: 'Unknown error' })) as { error: string };
    throw new Error(data.error ?? `HTTP ${response.status}`);
  }

  const data = await response.json() as { sessions: ChatSession[] };
  return data.sessions ?? [];
}

/**
 * セッションを削除する
 * DELETE /api/sessions/:id
 */
export async function deleteSession(sessionId: string): Promise<void> {
  const response = await fetch(`/api/sessions/${sessionId}`, {
    method: 'DELETE',
    credentials: 'same-origin',
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({ error: 'Unknown error' })) as { error: string };
    throw new Error(data.error ?? `HTTP ${response.status}`);
  }
}

/**
 * セッション詳細（session + messages）を取得する
 * GET /api/sessions/:id
 *
 * !response.ok 時は status を保持した ApiError を throw する。
 * 呼び出し側（ChatInterface）で 404（fallback）/ 401・403（再ログイン誘導）/
 * 500・ネットワークエラー（再試行トースト）を分岐するために必要（AC-4 失敗系マトリクス）。
 */
export async function fetchSession(sessionId: string, signal?: AbortSignal): Promise<SessionDetail> {
  const response = await fetch(`/api/sessions/${sessionId}`, {
    method: 'GET',
    credentials: 'same-origin',
    signal,
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({ error: 'Unknown error' })) as { error: string };
    throw new ApiError(data.error ?? `HTTP ${response.status}`, response.status);
  }

  return await response.json() as SessionDetail;
}
