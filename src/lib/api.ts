/**
 * Pages Functions API ラッパー
 *
 * フロントから /api/* エンドポイントを呼び出すためのユーティリティ。
 * useChat フック（@ai-sdk/react）は transport 経由で /api/chat を呼び出すため、
 * このファイルはセッション管理 API（/api/sessions）のみを扱う。
 */

export interface ChatSession {
  id: string;
  title: string;
  default_model: string;
  created_at: string;
  updated_at: string;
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
