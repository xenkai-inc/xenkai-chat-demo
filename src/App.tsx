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
 * セッション切替と mount key の分離（regression fix）:
 *   ChatInterface の key は activeSessionId ではなく専用の chatKey を使う。
 *   新規チャットの 1 通目送信で onSessionCreated が activeSessionId を
 *   undefined → uuid に更新するが、この経路では chatKey を変えない
 *   （= re-mount させない）。もし key を activeSessionId 由来にすると、
 *   ストリーミング中に ChatInterface が re-mount され、unmount 時の
 *   abort cleanup が in-flight な /api/chat fetch を切ってしまい、
 *   ストリーミング表示が消える・サーバ側 pipeTo が reject して
 *   往復が DB に保存されない、という regression を踏む。
 *   既存セッションへの切替（サイドバー選択・削除・404 fallback）は
 *   引き続き chatKey を更新して re-mount させ、mount 時の履歴 fetch を発火させる。
 */

import { useCallback, useState } from 'react';
import { ChatInterface } from './components/ChatInterface.js';
import { SessionList, loadSavedSessionId, saveSessionId } from './components/SessionList.js';

let newSessionKeyCounter = 0;

/** 「新規チャット」用の一意な mount key を生成する（新規→新規の連打でも re-mount させるため）。 */
function createNewChatKey(): string {
  newSessionKeyCounter += 1;
  return `new-${newSessionKeyCounter}`;
}

/** 初期表示用の chatKey を決める（localStorage 復元済みセッションがあればその ID、なければ新規 key）。 */
function activeSessionIdToInitialKey(sessionId: string | undefined): string {
  return sessionId ?? createNewChatKey();
}

export function App() {
  const [activeSessionId, setActiveSessionId] = useState<string | undefined>(
    loadSavedSessionId,
  );
  // ChatInterface の re-mount key。activeSessionId とは意図的に分離している（上記コメント参照）。
  const [chatKey, setChatKey] = useState<string>(() => activeSessionIdToInitialKey(loadSavedSessionId()));
  // 決定 G: 新規セッション作成時にインクリメントし、SessionList の一覧再取得を
  // トリガーする（サーバ生成タイトルをサイドバーに反映するため）。
  const [sessionsRefreshKey, setSessionsRefreshKey] = useState(0);

  const handleSelectSession = useCallback((sessionId: string | undefined) => {
    setActiveSessionId(sessionId);
    saveSessionId(sessionId);
    // 既存セッションへの切替は re-mount させ、mount 時の履歴 fetch を発火させる。
    setChatKey(sessionId ?? createNewChatKey());
  }, []);

  const handleNewSession = useCallback(() => {
    setActiveSessionId(undefined);
    saveSessionId(undefined);
    setChatKey(createNewChatKey());
  }, []);

  const handleSessionDeleted = useCallback(
    (deletedId: string) => {
      if (deletedId === activeSessionId) {
        setActiveSessionId(undefined);
        saveSessionId(undefined);
        setChatKey(createNewChatKey());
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
        setChatKey(createNewChatKey());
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
          key={chatKey} で、既存セッションへの切替・新規チャット開始時のみ
          ChatInterface を re-mount する（messages state リセット + 履歴 fetch）。
          新規チャットの 1 通目送信（onSessionCreated）では chatKey を変えないため
          re-mount しない（regression fix、上部コメント参照）。
        */}
        <ChatInterface
          key={chatKey}
          sessionId={activeSessionId}
          onSessionCreated={(id) => {
            setActiveSessionId(id);
            saveSessionId(id);
            setSessionsRefreshKey((k) => k + 1);
            // chatKey は意図的に更新しない（re-mount させない。regression fix）
          }}
          onSessionNotFound={handleSessionNotFound}
        />
      </div>
    </div>
  );
}
