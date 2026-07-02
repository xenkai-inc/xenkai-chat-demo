-- T0328 Step 2 Improvement Suggestion 1 対応: policy に WITH CHECK 追加
--
-- 目的:
--   FOR ALL policy は USING だけだと INSERT / UPDATE 時の他人 user_email 書き込みを止められない。
--   WITH CHECK を追加して防御層を完全化する。
--   Worker は Service Role Key で接続するため RLS は bypass されるが、policy の宣言完全性のため。
--
-- 適用方法:
--   Supabase Dashboard → SQL Editor → New Query → このファイルの全内容をコピペ → Run
--
-- 適用後の Verification:
--   - Verification セクション（ファイル末尾）参照
--
-- 関連:
--   - 001_init.sql で作成した policy を WITH CHECK 付きに置き換える
--   - reviewer judge 4.23/5.0 PASS の Improvement Suggestion 1（spec §6 Step 2 関連）

-- ============================================================
-- chat_sessions policy: WITH CHECK 追加
-- ============================================================

DROP POLICY IF EXISTS chat_sessions_user_isolation ON chat_sessions;

CREATE POLICY chat_sessions_user_isolation ON chat_sessions
  FOR ALL
  USING (
    user_email = current_setting('request.jwt.claims', true)::json->>'email'
  )
  WITH CHECK (
    user_email = current_setting('request.jwt.claims', true)::json->>'email'
  );

COMMENT ON POLICY chat_sessions_user_isolation ON chat_sessions
  IS '防御用 policy。anon role での直接接続を阻止。INSERT / UPDATE 時も WITH CHECK で他人 user_email 書き込みを防御。Worker（Service Role Key）は bypass するため、WHERE 句は Worker 側で必ず付与する。';

-- ============================================================
-- chat_messages policy: WITH CHECK 追加
-- ============================================================

DROP POLICY IF EXISTS chat_messages_user_isolation ON chat_messages;

CREATE POLICY chat_messages_user_isolation ON chat_messages
  FOR ALL
  USING (
    session_id IN (
      SELECT id FROM chat_sessions
      WHERE user_email = current_setting('request.jwt.claims', true)::json->>'email'
    )
  )
  WITH CHECK (
    session_id IN (
      SELECT id FROM chat_sessions
      WHERE user_email = current_setting('request.jwt.claims', true)::json->>'email'
    )
  );

COMMENT ON POLICY chat_messages_user_isolation ON chat_messages
  IS '防御用 policy。anon role での直接接続を阻止。INSERT / UPDATE 時も WITH CHECK で他人セッションへの書き込みを防御。Worker（Service Role Key）は bypass するため、WHERE 句は Worker 側で必ず付与する。';

-- ==========================================
-- Verification（適用後の動作確認用）
-- ==========================================

-- 1. policy 一覧確認（4 つの permission がすべて含まれていること = WITH CHECK 機能）
SELECT
  schemaname, tablename, policyname,
  permissive, roles, cmd,
  qual,        -- USING 句
  with_check   -- WITH CHECK 句（NULL でないこと）
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('chat_sessions', 'chat_messages')
ORDER BY tablename, policyname;
-- 期待: with_check カラムが両 policy で非 NULL になっている

-- 2. INSERT 防御の動作確認（SQL Editor は Service Role 相当で bypass されるので、
--    実際の防御は anon role で別途確認。policy 定義の存在だけ確認する）
