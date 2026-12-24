# アーキテクチャ

popup.js が `chrome.runtime.sendMessage` で background.js（Service Worker）と通信する。API 呼び出しとトークン管理は全て background に集約する。

## メッセージ

| Action | 用途 |
|---|---|
| `CHECK_AUTH` | 認証状態確認 |
| `LOGIN` | OAuth 開始（state で CSRF 防御） |
| `LOGOUT` | トークン削除 |
| `GET_COLLECTIONS` | コレクション一覧（ルート + 子） |
| `GET_BOOKMARKS` | 選択コレクションの全ブックマーク取得とキャッシュ更新 |

`onMessage` は `sender.id === chrome.runtime.id` のメッセージだけ処理する。非同期 handler は `.catch(e => sendResponse({ error: e.message }))` で必ず応答する。

## Background

- OAuth は `chrome.identity.launchWebAuthFlow` + state 検証。認証情報は `background.js` の `OAuthClients` に置き、popup へ出さない。Raindrop.io に PKCE が無いため client_secret が配布 ZIP から漏れるのは既知の制約。
- トークンは期限5分前に自動更新し、`refreshPromise` で並行更新を単一化する。
- `apiFetch` が Authorization を付与する。401 はトークン削除して `{ error: "unauthorized" }`。network エラーは `{ error: "network" }` で分離し、popup はログイン画面へ戻さずネットワークエラーを表示する。
- `fetchWithTimeout()` が全 fetch に `AbortSignal.timeout(15s)` を付ける。
- コレクションはルート（`/collections`）と子（`/collections/childrens`）を並行取得し、`Map<parent_id, child[]>` で突合する。
- ブックマークは初回ページの `count` から残りを concurrency=6 で並列取得し、`_id` の重複をまとめて最後に1回だけ `Intl.Collator("ja")` でソートする。429 は解除まで待って取り直す。
- 選択中コレクションは browser 起動・コレクション変更・5分間隔の `chrome.alarms` で事前取得する。同じコレクションへの並行取得は Promise coalescing で単一化する。

## Popup

3画面（ログイン / メイン / 設定）を `hidden` 属性で切り替える。キャッシュ（選択 ID 一致）を即描画し、ネットワークを待たない。起動時は検索欄へフォーカスし、画面を移るたびに移動先へフォーカスを移す。コレクションは見出しの popover と設定画面の両方で選べ、描画は `showCollections()` を共用する。取得エラーは `state.errorText` に持ち、解消するまで「空」と区別して再試行を出す（前回の一覧があれば黙って維持）。読み上げは常設の `#live-status` / `#live-alert` に集約する。一覧の Tab 停止点は1つで、行の移動は矢印キー。検索は `_titleLower` / `_domainLower` を事前計算したローカルフィルタ。`loadGeneration` で古い非同期ロードを破棄する。favicon は Google Favicon Service（`FAVICON_SIZE` で一元化、プライバシーポリシーに開示済み）。テーマは CSS カスタムプロパティ（`auto` は OS 追従、`light`/`dark` は `<html>` のクラス）。

## Storage（chrome.storage.local）

`accessToken` / `refreshToken` / `tokenExpiry` / `selectedCollection`（`{ _id, title }` か null）/ `themeMode`（auto・light・dark）/ `linkOpenMode`（newTab・current）/ `bookmarksCache`（`{ collectionId, savedAt, items[] }`）。
