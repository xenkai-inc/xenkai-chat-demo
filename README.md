# Xenkai Chat — chat.xenkai.jp

> これは Xenkai LLM 基盤（`@xenkai-inc/llm` / `@xenkai-inc/cf-access`）の demo / 参照実装です。
> これらの SDK は npmjs から認証なしで install できます（`npm install` のみで解決、GitHub Packages や社内 registry の設定は不要）。
>
> **注意**: `AUD` / team domain / Supabase 接続先は各アプリが自分の env で独立して持つものです。この demo に記載の値をコピペ流用しないでください（この demo 専用の値であり、他アプリで再利用すると認可・データの混線を招きます）。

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

ローカル開発時は `apps/chat/.dev.vars`（`.gitignore` 済み）に機密値を記述する:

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

## Cloudflare Pages 初回デプロイ手順

### 1. Dashboard で production branch を事前設定（重要）

T0327 の学びより、**デプロイ前に必ず** Cloudflare Dashboard で設定する。

1. Cloudflare Dashboard > Pages > `xenkai-chat` プロジェクトを開く
2. **Settings > Builds & deployments > Production branch** を `main` に設定
3. Save

### 2. 初回プロジェクト作成 & デプロイ

```bash
cd ~/develop/xenkai-citizen-dev-platform/apps/chat
npm run build
npx wrangler pages deploy dist --project-name=xenkai-chat --branch=main
```

プロンプトが表示された場合は `main` を入力する（Cloudflare Pages production branch 3重防御: §6 Step 5）。

### 3. 以降のデプロイ（package.json の deploy script）

```bash
cd apps/chat
npm run deploy
# = npm run build && wrangler pages deploy dist --project-name=xenkai-chat --branch=main
```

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
6. サイドバーにセッションが追加されること確認
7. ページをリロードして、前回のセッションが保持されること確認（localStorage）

## アーキテクチャ

```
ブラウザ（chat.xenkai.jp）
  React + useChat
  └── POST /api/chat（同一オリジン）
        ↓
Pages Functions /api/chat
  Cf-Access-Jwt-Assertion を取得
  @xenkai-inc/llm SDK で Worker を呼び出し
        ↓
llm.xenkai.jp（Cloudflare Worker）
  Linked App Token 検証
  AI Gateway 経由で Claude/Gemini
  Supabase に履歴保存
```

## 技術スタック

| 層 | 使用技術 |
|---|---|
| フロント | TypeScript / Vite / React 18 |
| チャット hooks | `@ai-sdk/react@^2.0.0` / `ai@^7.0.0` |
| Pages Functions | TypeScript / `@xenkai-inc/llm` SDK |
| スタイリング | 素の CSS（Tailwind 不使用） |
| デプロイ | Cloudflare Pages |
