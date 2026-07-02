# Xenkai Chat — chat.xenkai.jp

> これは Xenkai LLM 基盤（`@xenkai-inc/llm` / `@xenkai-inc/cf-access`）の demo / 参照実装です。
> これらの SDK は npmjs から認証なしで install できます（`npm install` のみで解決、GitHub Packages や社内 registry の設定は不要）。
>
> **注意**: `AUD` / team domain / Supabase 接続先は各アプリが自分の env で独立して持つものです。この demo に記載の値をコピペ流用しないでください（この demo 専用の値であり、他アプリで再利用すると認可・データの混線を招きます）。
>
> **注意（LLM 文脈の信頼モデル）**: この demo は LLM に送る会話文脈をクライアントが送信する `messages` 配列にそのまま信頼する割り切った設計です（サーバは DB から文脈を組み立て直さない）。参照実装としてのシンプルさを優先した判断であり、この demo の脅威モデル（社内メンバー限定・低リスク）では許容していますが、悪意あるクライアントが `messages` を改ざん・偽装して送ることは技術的に可能です。本番アプリでこのパターンを真似る場合は、履歴の改ざん・なりすましへの耐性（サーバ側での履歴検証や DB からの文脈再構成など）を別途検討してください。

Cloudflare Pages + Pages Functions 構成のチャットアプリ。
Vite + React のフロントに Pages Functions の `/api/chat` ハンドラが `@xenkai-inc/llm` SDK 経由で `llm.xenkai.jp` を呼び出す。

## 依存関係インストール

このリポジトリのルートで実行する。

```bash
npm install
```

## ビルド

```bash
npm run build
```

## 環境変数登録

Pages Functions は `wrangler.toml` の `[vars]` セクションに公開 URL と publishable key を記載済み。
**Secret は wrangler.toml に書かない。** Pages Dashboard または wrangler コマンドで登録する。

環境変数の種別と登録先:

| 変数名 | 種別 | 登録先 |
|--------|------|--------|
| `SUPABASE_URL` | 公開値 | `wrangler.toml [vars]`（コミット可） |
| `CF_ACCESS_TEAM_DOMAIN` | 公開値 | `wrangler.toml [vars]`（コミット可） |
| `SUPABASE_SECRET_KEY` | 機密（Service Role Key） | Dashboard secret / `.dev.vars`（コミット不可） |
| `CF_ACCESS_AUD` | 機密（Cloudflare Access Application AUD） | Dashboard secret / `.dev.vars`（コミット不可） |

ローカル開発時はリポジトリルートの `.dev.vars`（`.gitignore` 済み）に機密値を記述する:

```
SUPABASE_SECRET_KEY=<your-service-role-key>
CF_ACCESS_AUD=<your-cf-access-application-aud>
```

本番・Preview 環境への Secret 登録:

```bash
# Pages Dashboard 経由
# Cloudflare Dashboard > Pages > xenkai-chat > Settings > Environment variables

# または wrangler コマンド（preview / production を指定）
wrangler pages secret put SUPABASE_SECRET_KEY --project-name=xenkai-chat
wrangler pages secret put CF_ACCESS_AUD --project-name=xenkai-chat
```

## Cloudflare Pages デプロイ手順

本リポは既存の Pages プロジェクト `xenkai-chat`（chat.xenkai.jp）へ Direct Upload でデプロイする（monorepo 時代に作成済みのプロジェクト・カスタムドメイン・Dashboard secret をそのまま利用）。

### 1. Dashboard の production branch 設定（設定済み・参考）

Cloudflare Dashboard > Pages > `xenkai-chat` > **Settings > Builds & deployments > Production branch** = `main`（T0327 の学びによる3重防御の1つ。新環境に複製する場合はデプロイ前に必ず設定）。

### 2. デプロイ（package.json の deploy script）

```bash
cd ~/develop/xenkai-chat-demo
npm run deploy
# = npm run build && wrangler pages deploy dist --project-name=xenkai-chat --branch=main
```

プロンプトが表示された場合は `main` を入力する（production branch 3重防御）。

## DNS 設定（chat.xenkai.jp）

1. Cloudflare Dashboard > DNS で CNAME レコードを追加:
   - **Type**: CNAME
   - **Name**: `chat`
   - **Target**: `xenkai-chat.pages.dev`（または Cloudflare Pages が自動生成するドメイン）
   - **Proxy status**: Proxied（オレンジ雲）

2. Pages Dashboard > Custom domains > `chat.xenkai.jp` を追加

## Cloudflare Access Application 登録

1. Zero Trust dashboard > Access > Applications > **Add an application**
2. **Self-hosted** を選択
3. 設定:
   - **Application name**: `Xenkai Chat`
   - **Subdomain**: `chat`
   - **Domain**: `xenkai.jp`
4. Policy 設定:
   - **Policy name**: `Allow Xenkai members`
   - **Action**: Allow
   - **Include**: Emails ending in `@xenkai.jp`
5. Save → **Application UUID をコピー**（次のステップで使用）

## Linked App Token policy 設定（llm.xenkai.jp 側）

chat.xenkai.jp の Pages Functions が `llm.xenkai.jp` を Linked App Token で呼ぶために必要。

1. Zero Trust dashboard > Access > Applications > `llm.xenkai.jp` > Policies タブ
2. **Add a policy**:
   - **Policy name**: `Allow chat.xenkai.jp via Linked App Token`
   - **Action**: Allow
   - **Decision**: `non_identity`（重要）
   - **Include**: `Linked App Token` → chat.xenkai.jp の Application UUID を入力
3. Save

## 動作確認手順

1. シークレット（プライベート）モードで `https://chat.xenkai.jp` にアクセス
2. Cloudflare Access のログイン画面が表示される → `@xenkai.jp` アカウントでログイン
3. チャット画面が表示される
4. メッセージを送信 → ストリーミング応答が返ること確認
   - Network タブで `/api/chat` の最初のレスポンスチャンクまでの時間が **3秒以内**（spec §2.2）
5. モデルを切替（Claude / Gemini）して再送信 → 異なる応答が返ること確認
6. サイドバーにセッションが追加され、タイトルが本文の先頭（初回 user メッセージ先頭 30 文字）から自動生成されていること確認
7. ページをリロードして、前回のセッションが保持されること確認（localStorage）
8. 1 往復（送信 → 応答）したセッションでページをリロード、またはサイドバーから別セッションを選択後に元のセッションを再選択 → それまでの会話（user + assistant 双方）が復元表示されること確認
9. 復元したセッションに続けてメッセージを送信 → 過去の文脈を踏まえた応答が返ること確認（文脈継続）

## アーキテクチャ

```
ブラウザ（chat.xenkai.jp）
  React（自前 fetch + ReadableStream で AI SDK v7 UIMessage SSE を消費。useChat は不使用）
  └── POST /api/chat, GET /api/sessions, GET /api/sessions/:id（同一オリジン）
        ↓
Pages Functions /api/chat, /api/sessions
  Cf-Access-Jwt-Assertion を取得・検証（extractVerifiedEmail）
  @xenkai-inc/llm SDK で Worker を呼び出し
  レスポンスを tee して assistant text を抽出し、自前 Supabase に履歴保存・読み出し
        ↓
llm.xenkai.jp（Cloudflare Worker）
  Linked App Token 検証
  AI Gateway 経由で Claude/Gemini
  ステートレス（履歴は一切保持しない）
```

履歴の永続化・読み出し・セッションタイトル生成は chat demo 自身の Pages Functions と自前 Supabase の責務であり、基盤 Worker（llm.xenkai.jp）は関与しない。「履歴を残したいアプリは自分の DB を自分で用意する」という基盤側の設計方針に沿った構成。

## 技術スタック

| 層 | 使用技術 |
|---|---|
| フロント | TypeScript / Vite / React 18（`useChat` 不使用。`useState` + 自前 fetch + ReadableStream） |
| ストリーミング形式 | `ai@^7.0.0` の UIMessage SSE（`text-delta` の `delta` フィールド）をサーバ・クライアント双方で自前 parse |
| Pages Functions | TypeScript / `@xenkai-inc/llm` SDK / `@supabase/supabase-js`（履歴 R/W） |
| スタイリング | 素の CSS（Tailwind 不使用） |
| デプロイ | Cloudflare Pages |
