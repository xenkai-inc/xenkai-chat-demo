/**
 * Pages Functions 共通環境変数型定義（W7）
 *
 * chat.ts / sessions.ts / sessions/[id].ts で重複していた `interface Env` を一元化。
 * db.ts の `DbEnv` は SUPABASE_URL / SUPABASE_SECRET_KEY のみを参照する subset であり、
 * このファイルの Env と互換性がある（Env を DbEnv として渡せる）。
 */

export interface Env {
  SUPABASE_URL: string;
  SUPABASE_SECRET_KEY: string;
  CF_ACCESS_TEAM_DOMAIN: string;
  CF_ACCESS_AUD: string;
}
