# DifyとDiscord Botの連携
Dify APIを使用したDiscord botです。このbotは、DiscordのスラッシュコマンドでDify APIと対話することができます。
バックエンドはCloudflare Workersです。

## 機能
- Discordのスラッシュコマンドに応答
- Dify APIを使用したチャット機能
- エラーハンドリングとログ出力

## セットアップ
### 必要条件
- Node.js (v22.19.0以上。wrangler 4.173 以降の最低要件)
- npm
- Cloudflare Workers
- Discordアプリケーションの公開鍵
- Dify APIキー

### Cloudflare Workersのセットアップ
1. Cloudflareアカウントを作成
2. Workersをインストール：
```bash
npm install -g wrangler
wrangler login
```

### インストール
1. リポジトリをクローン：
```bash
git clone https://github.com/sinoda1114/dify-discord-bot.git
cd dify-discord-bot
```

2. 依存関係をインストール：
```bash
npm ci
```

### Difyの設定
Difyでボットを作成し、APIキーを取得

### Discord Botの設定
1. Discord Developer Portalでアプリケーションを作成
2. General Information の Public Key を控える（`DISCORD_PUBLIC_KEY` に使う）
3. OAuth2設定でスラッシュコマンド権限を付与
4. `/chat` コマンドを登録する。このリポジトリに登録用のスクリプトはないので、[Discord の手順](https://docs.discord.com/developers/interactions/application-commands#registering-a-command)で、文字列の引数を1つ持つ `chat` を登録する
5. デプロイ後に、Interactions Endpoint URL へ Worker の URL を設定する

### 環境変数の設定
以下の環境変数をCloudflare Workersのシークレットとして設定：
```bash
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DIFY_API_KEY
```

`DIFY_API_ENDPOINT` は、Cloudflare のダッシュボードで Worker の環境変数に設定する。値はチャット API の URL 全体（例: `https://<Difyのホスト>/v1/chat-messages`）。

### デプロイ
```bash
npx wrangler deploy
```
main へのマージでは公開されない。

## 開発
```bash
npm test        # テスト（Discord と Dify には接続しない）
npm run lint
npm run build   # 型チェック
```

## 使用方法
1. Discordサーバーにボットを追加
2. `/chat` コマンドを使用してDifyと対話

## トラブルシューティング
- エラーが発生した場合は、`wrangler tail`でログを確認
- APIキーとエンドポイントが正しく設定されているか確認
- Discord Developer PortalでInteractions Endpoint URLが正しく設定されているか確認

---
- [Discord API](https://discord.com/developers/docs/intro)
- [Dify](https://dify.ai/)
- [Cloudflare Workers](https://workers.cloudflare.com/)
