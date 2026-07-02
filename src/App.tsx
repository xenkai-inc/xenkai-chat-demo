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
 *   useChat の messages state をリセットする。
 */

import { useCallback, useState } from 'react';
import { ChatInterface } from './components/ChatInterface.js';
import { SessionList, loadSavedSessionId, saveSessionId } from './components/SessionList.js';

export function App() {
  const [activeSessionId, setActiveSessionId] = useState<string | undefined>(
    loadSavedSessionId,
  );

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
        />

        {/*
          key={activeSessionId ?? 'new'} で、セッション切替時に ChatInterface を re-mount。
          useChat の messages state（会話履歴）がリセットされる。
        */}
        <ChatInterface
          key={activeSessionId ?? 'new'}
          sessionId={activeSessionId}
          onSessionCreated={(id) => {
            setActiveSessionId(id);
            saveSessionId(id);
          }}
        />
      </div>
    </div>
  );
}
