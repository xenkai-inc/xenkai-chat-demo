/**
 * App — チャットアプリのルートコンポーネント
 *
 * レイアウト:
 *   ┌──────────────────────────────┐
 *   │ ヘッダー                     │
 *   ├──────────┬───────────────────┤
 *   │ サイドバー│ チャットメイン     │
 *   │ セッション│ MessageList       │
 *   │ 一覧     │ + 入力欄（モデル） │
 *   └──────────┴───────────────────┘
 *
 * 状態管理:
 *   - activeSessionId: 現在のセッション ID（localStorage で永続化）
 *   - model は ChatInterface 内で localStorage を使って管理（セッション独立）
 *
 * セッション切替:
 *   ChatInterface は key={activeSessionId ?? 'new'} で re-mount し、
 *   messages state をリセットする（mount 時に sessionId があれば履歴を fetch）。
 */

import { useCallback, useState } from 'react';
import { ChatInterface } from './components/ChatInterface.js';
import { SessionList, loadSavedSessionId, saveSessionId } from './components/SessionList.js';

export function App() {
  const [activeSessionId, setActiveSessionId] = useState<string | undefined>(
    loadSavedSessionId,
  );
  // 決定 G: 新規セッション作成時にインクリメントし、SessionList の一覧再取得を
  // トリガーする（サーバ生成タイトルをサイドバーに反映するため）。
  const [sessionsRefreshKey, setSessionsRefreshKey] = useState(0);

  const handleSelectSession = useCallback((sessionId: string | undefined) => {
    setActiveSessionId(sessionId);
    saveSessionId(sessionId);
  }, []);

  const handleNewSession = useCallback(() => {
    setActiveSessionId(undefined);
    saveSessionId(undefined);
  }, []);

  const handleSessionDeleted = useCallback(
    (deletedId: string) => {
      if (deletedId === activeSessionId) {
        setActiveSessionId(undefined);
        saveSessionId(undefined);
      }
    },
    [activeSessionId],
  );

  // GET /api/sessions/:id が 404（不存在 or 他人所有）を返した場合のフォールバック。
  // localStorage のセッション ID をクリアし、新規チャット状態に戻す（handleSessionDeleted と同型）。
  const handleSessionNotFound = useCallback(
    (notFoundId: string) => {
      if (notFoundId === activeSessionId) {
        setActiveSessionId(undefined);
        saveSessionId(undefined);
      }
    },
    [activeSessionId],
  );

  return (
    <div className="app">
      <header className="app-header">
        <span className="app-header__logo">Xenkai Chat</span>
      </header>

      <div className="app-body">
        <SessionList
          activeSessionId={activeSessionId}
          onSelectSession={handleSelectSession}
          onNewSession={handleNewSession}
          onSessionDeleted={handleSessionDeleted}
          refreshKey={sessionsRefreshKey}
        />

        {/*
          key={activeSessionId ?? 'new'} で、セッション切替時に ChatInterface を re-mount。
          messages state（会話履歴）がリセットされ、mount 時に履歴 fetch が走る。
        */}
        <ChatInterface
          key={activeSessionId ?? 'new'}
          sessionId={activeSessionId}
          onSessionCreated={(id) => {
            setActiveSessionId(id);
            saveSessionId(id);
            setSessionsRefreshKey((k) => k + 1);
          }}
          onSessionNotFound={handleSessionNotFound}
        />
      </div>
    </div>
  );
}
