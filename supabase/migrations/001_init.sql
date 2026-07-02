-- T0328 Step 2: chat_sessions / chat_messages テーブル + RLS policy
--
-- 適用方法:
--   1. Supabase Dashboard → SQL Editor → New Query
--   2. このファイルの全内容をコピペ
--   3. Run（適用には数秒）
--
-- 適用後の Verification:
--   - SQL Editor で `SELECT * FROM chat_sessions;` がエラーなく空配列を返す
--   - Table Editor で chat_sessions / chat_messages の RLS が ON になっている
--   - 下記 Verification セクションの test insert/select で動作確認
--
-- 関連 spec: vault/05_tasks/.specs/T0328-xenkai-llm-sdk-chat-app-prototype/spec.md §5.2
-- PostgreSQL 17 想定（Supabase 標準）
-- gen_random_uuid() は Supabase デフォルトで有効（pgcrypto 相当の uuid-ossp 含む）

-- ============================================================
-- テーブル作成
-- ============================================================

-- チャットセッションのメタデータ
CREATE TABLE chat_sessions (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_email    TEXT        NOT NULL,
  title         TEXT        NOT NULL DEFAULT 'New Chat',
  default_model TEXT        NOT NULL DEFAULT 'claude-sonnet-4-6',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE chat_sessions IS 'チャットセッションのメタデータ。user_email 単位で隔離する。';
COMMENT ON COLUMN chat_sessions.user_email IS 'Cloudflare Access JWT の email クレーム。Worker が必ず WHERE 句で絞り込む。';
COMMENT ON COLUMN chat_sessions.default_model IS '前回使用モデルを記憶。新規セッション時のデフォルト値として使用。';

-- チャットメッセージ本体
CREATE TABLE chat_messages (
  id            UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id    UUID        NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role          TEXT        NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content       TEXT        NOT NULL,
  model         TEXT,
  input_tokens  INT,
  output_tokens INT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE chat_messages IS 'チャットメッセージ本体。session_id は chat_sessions.id の外部キー（CASCADE DELETE）。';
COMMENT ON COLUMN chat_messages.model IS 'このメッセージを生成したモデル名（assistant のみ）。user/system ロールは NULL 可。';
COMMENT ON COLUMN chat_messages.input_tokens IS 'AI Gateway / プロバイダが返す usage.input_tokens。';
COMMENT ON COLUMN chat_messages.output_tokens IS 'AI Gateway / プロバイダが返す usage.output_tokens。';

-- ============================================================
-- Index
-- ============================================================

-- セッション一覧取得（GET /api/sessions）で頻繁に使用
CREATE INDEX idx_chat_sessions_user_email ON chat_sessions(user_email);

-- メッセージ一覧取得（セッション詳細）で頻繁に使用
CREATE INDEX idx_chat_messages_session_id ON chat_messages(session_id);

-- ============================================================
-- updated_at 自動更新トリガー
-- ============================================================

-- トリガー関数: UPDATE 時に updated_at を NOW() に設定
CREATE OR REPLACE FUNCTION trigger_set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

COMMENT ON FUNCTION trigger_set_updated_at() IS 'UPDATE 時に updated_at を自動更新する汎用トリガー関数。';

-- chat_sessions の updated_at 自動更新
DROP TRIGGER IF EXISTS set_updated_at_chat_sessions ON chat_sessions;

CREATE TRIGGER set_updated_at_chat_sessions
  BEFORE UPDATE ON chat_sessions
  FOR EACH ROW
  EXECUTE FUNCTION trigger_set_updated_at();

-- ============================================================
-- RLS（Row Level Security）有効化
-- ============================================================

-- Worker は Service Role Key で接続するため RLS は bypass される。
-- 全 SELECT / INSERT / UPDATE / DELETE で `WHERE user_email = {JWT.email}` を
-- 必須付与する実装責任が Worker 側にある。
-- この policy は防御として定義する（万一 anon role で接続した場合の保険）。
-- 参照: spec §4.2「Service Role Key + WHERE 句必須付与」

ALTER TABLE chat_sessions  ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages  ENABLE ROW LEVEL SECURITY;

-- ============================================================
-- RLS Policy
-- ============================================================

-- chat_sessions: JWT.email と user_email が一致する行のみアクセス可能
DROP POLICY IF EXISTS chat_sessions_user_isolation ON chat_sessions;

CREATE POLICY chat_sessions_user_isolation ON chat_sessions
  FOR ALL
  USING (
    user_email = current_setting('request.jwt.claims', true)::json->>'email'
  );

COMMENT ON POLICY chat_sessions_user_isolation ON chat_sessions
  IS '防御用 policy。anon role での直接接続を阻止。Worker（Service Role Key）は bypass するため、WHERE 句は Worker 側で必ず付与する。';

-- chat_messages: 自分のセッションに属するメッセージのみアクセス可能
DROP POLICY IF EXISTS chat_messages_user_isolation ON chat_messages;

CREATE POLICY chat_messages_user_isolation ON chat_messages
  FOR ALL
  USING (
    session_id IN (
      SELECT id FROM chat_sessions
      WHERE user_email = current_setting('request.jwt.claims', true)::json->>'email'
    )
  );

COMMENT ON POLICY chat_messages_user_isolation ON chat_messages
  IS '防御用 policy。anon role での直接接続を阻止。chat_sessions 越しに user_email を確認。Worker（Service Role Key）は bypass するため、WHERE 句は Worker 側で必ず付与する。';

-- ============================================================
-- Verification 用クエリ（コピペで動作確認可能）
-- ============================================================
--
-- 1. テーブル存在確認
--    SELECT table_name FROM information_schema.tables
--    WHERE table_schema = 'public' AND table_name IN ('chat_sessions', 'chat_messages');
--
-- 2. RLS 有効確認（両テーブルで rowsecurity = true になること）
--    SELECT tablename, rowsecurity FROM pg_tables
--    WHERE schemaname = 'public' AND tablename IN ('chat_sessions', 'chat_messages');
--
-- 3. test insert
--    INSERT INTO chat_sessions (user_email, title)
--    VALUES ('test@xenkai.jp', 'Test Session')
--    RETURNING id, user_email, title, created_at, updated_at;
--
-- 4. updated_at トリガー確認
--    UPDATE chat_sessions SET title = 'Updated Title'
--    WHERE user_email = 'test@xenkai.jp'
--    RETURNING id, title, updated_at;
--    -- updated_at が変わっていれば OK
--
-- 5. メッセージ insert + CASCADE DELETE 確認
--    INSERT INTO chat_messages (session_id, role, content, model, input_tokens, output_tokens)
--    SELECT id, 'user', 'こんにちは', NULL, 10, 0
--    FROM chat_sessions WHERE user_email = 'test@xenkai.jp';
--
--    SELECT cm.id, cm.role, cm.content FROM chat_messages cm
--    JOIN chat_sessions cs ON cm.session_id = cs.id
--    WHERE cs.user_email = 'test@xenkai.jp';
--
-- 6. クリーンアップ（CASCADE で chat_messages も削除される）
--    DELETE FROM chat_sessions WHERE user_email = 'test@xenkai.jp';
