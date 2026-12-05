# 認証とトークン管理

## 目的と責務

Raindrop.io の OAuth 認証情報とトークンを background に閉じ込め、popup からは `sendMessage` 経由でだけ使えるようにする。

## データフロー

- `LOGIN`: background が `chrome.identity.launchWebAuthFlow` で認可コードを取得し、ランダムな `state` を照合してトークンへ交換する。クライアント設定は、`getRedirectURL()` が `.chromiumapp.org/` で終われば Chrome 用、それ以外は Firefox 用を `OAuthClients` から選ぶ。
- `CHECK_AUTH`: アクセストークンの存在だけを判定する。有効性の確認と更新は API 利用時に行う。
- トークンは期限5分前から更新する。更新は `refreshPromise` を共有して並行実行を1回にまとめる。
- API が401を返したときは、GET/HEAD に限りトークン更新後に一度だけ再試行し、再び401ならログアウトする。

## 不変条件

- OAuth と Raindrop.io API の fetch は15秒でタイムアウトする。
- 通信障害と更新時の408・429・5xx では認証情報を保持し、有効期限内の既存トークンだけを使う。更新時のそれ以外の4xx は認証失効とする。
- 応答は `network` と `unauthorized` を区別する。一時的な通信断でログイン画面へ戻さないためである。
- ログアウト・認証失効時はトークン、選択コレクション、キャッシュを削除する。
- メッセージは `sender.id === chrome.runtime.id` の場合だけ処理し、非同期例外もエラー応答に変換する。

## 採用判断

- Raindrop.io は PKCE を提供しないため client secret が必要になる。配布物は公開されるので秘匿はできないが、popup に露出させない境界だけは保つ。
- 保存先は `chrome.storage.local` の `accessToken`・`refreshToken`・`tokenExpiry`。
