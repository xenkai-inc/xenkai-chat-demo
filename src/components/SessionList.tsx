/**
 * SessionList — サイドバーのセッション一覧
 *
 * /api/sessions から取得したセッションを表示する。
 * 新規チャット作成・セッション切替・セッション削除を担当。
 *
 * localStorage でセッション ID を記憶（再訪時に継続: spec OQ-8）。
 */

import { useCallback, useEffect, useState } from 'react';
import { fetchSessions, deleteSession, type ChatSession } from '../lib/api.js';

const LOCAL_STORAGE_SESSION_KEY = 'xenkai-chat-session-id';

/**
 * localStorage からセッション ID を読み込む
 */
export function loadSavedSessionId(): string | undefined {
  try {
    const saved = localStorage.getItem(LOCAL_STORAGE_SESSION_KEY);
    return saved ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * セッション ID を localStorage に保存する
 */
export function saveSessionId(sessionId: string | undefined): void {
  try {
    if (sessionId) {
      localStorage.setItem(LOCAL_STORAGE_SESSION_KEY, sessionId);
    } else {
      localStorage.removeItem(LOCAL_STORAGE_SESSION_KEY);
    }
  } catch {
    // localStorage 利用不可の場合は無視
  }
}

interface SessionListProps {
  activeSessionId: string | undefined;
  onSelectSession: (sessionId: string | undefined) => void;
  onNewSession: () => void;
  /** セッション削除後に呼ぶコールバック（削除されたのがアクティブセッションなら新規へ） */
  onSessionDeleted?: (deletedId: string) => void;
  /**
   * 一覧の再取得トリガー（決定 G）。値が変化するたびに loadSessions を再実行する。
   * 新規セッション作成時にサーバ生成タイトルをサイドバーへ反映するために使う。
   */
  refreshKey?: number;
}

export function SessionList({
  activeSessionId,
  onSelectSession,
  onNewSession,
  onSessionDeleted,
  refreshKey,
}: SessionListProps) {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadSessions = useCallback(async () => {
    try {
      const data = await fetchSessions();
      setSessions(data);
    } catch (err) {
      // セッション一覧の取得失敗はサイレントに扱う（チャット機能は継続）
      console.warn('[SessionList] fetch failed:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSessions();
    // refreshKey は値の変化のみをトリガーに使う（決定 G）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadSessions, refreshKey]);

  // セッション削除
  const handleDelete = async (e: React.MouseEvent, sessionId: string) => {
    e.stopPropagation();
    if (deletingId) return; // 多重クリック防止

    setDeletingId(sessionId);
    try {
      await deleteSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      onSessionDeleted?.(sessionId);
    } catch (err) {
      console.error('[SessionList] delete failed:', err);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <aside className="sidebar" aria-label="セッション一覧">
      <div className="sidebar__header">
        <span className="sidebar__title">履歴</span>
        <button
          type="button"
          className="sidebar__new-btn"
          onClick={onNewSession}
          aria-label="新規チャットを開始"
        >
          ＋ 新規
        </button>
      </div>

      <div className="sidebar__list" role="list">
        {loading ? (
          <div className="sidebar__loading" aria-busy="true">
            読み込み中...
          </div>
        ) : sessions.length === 0 ? (
          <div className="sidebar__empty">
            チャット履歴がありません
          </div>
        ) : (
          sessions.map((session) => (
            <div
              key={session.id}
              className={`session-item${session.id === activeSessionId ? ' session-item--active' : ''}`}
              role="listitem"
              onClick={() => onSelectSession(session.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectSession(session.id);
                }
              }}
              tabIndex={0}
              aria-selected={session.id === activeSessionId}
              aria-label={`セッション: ${session.title}`}
            >
              <span className="session-item__title" title={session.title}>
                {session.title}
              </span>
              <button
                type="button"
                className="session-item__delete"
                onClick={(e) => void handleDelete(e, session.id)}
                disabled={deletingId === session.id}
                aria-label={`セッション「${session.title}」を削除`}
              >
                ×
              </button>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}
