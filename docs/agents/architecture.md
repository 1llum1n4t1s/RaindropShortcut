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
| `OPEN_FROM_SIDEBAR` | アイコン列で押されたリンクを開く（Firefox は Web ページ内の iframe で `tabs` を使えないため） |
| `GET_SITE_ICON` | アイコン列で、Google の favicon が小さいサイト本体の高解像度アイコンを取得 |
| `SITE_ICON_FOUND` | background から開いている列へ、見つかったアイコンの反映を指示 |
| `GET_SIDEBAR_STATE` | 左端のアイコン列を出すべきかの確認（content script から） |
| `PING_SIDEBAR` | background から各タブへ、列の content script が生きているかの確認 |
| `REMOVE_SIDEBAR` | background から各タブの content script へ、列の撤去を指示 |

`onMessage` は `sender.id === chrome.runtime.id` のメッセージだけ処理し、content script からは `GET_SIDEBAR_STATE` 以外を受け付けない。非同期 handler は `.catch(e => sendResponse({ error: e.message }))` で必ず応答する。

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

## 左端のアイコン列（src/sidebar/）

設定 `sidebarEnabled`・ログイン中・任意権限（`SidebarPermissions`）がそろったときだけ、background の `syncSidebar()` が `frame.js` を content script として登録し、開いているタブへも注入する。欠けたら登録を外して列を消し、設定がオフなら権限も手放す。popup は設定の保存と権限の要求だけを行う（権限の確認画面で popup が閉じても、`permissions.onAdded` で有効になる）。

`frame.js` は `sidebar.html` の iframe と左余白をページへ足すだけで、ブックマークは iframe 内の `sidebar.js` が `bookmarksCache` から描く（ページから一覧を読めないようにするため）。トークンを守るため、`storage.local` は `setAccessLevel` で content script から読めなくしている（API の無い Firefox を除く）。列の追加は `load` の後（遅いページは DOM 完成の2秒後）まで待つ。先に足すと、React 18 が `<html>` 全体を描き直すサイトがある。`<html>` の余白は画面を基準に置かれた要素（`position: fixed` と、基準になる祖先の無い `absolute`）に効かないため、列の幅を縦に当たり判定して見つけた要素へ、アニメーションの重ね合わせで `margin-left` を足す（`left` を変えると開閉するメニューが閉じなくなり、`transform` は中の `fixed` の基準を変える。`style` 属性はページ側の書き換えと衝突する）。`pointer-events: none` の要素、closed な shadow root の中、余白を `!important` で指定した要素、本文の流れの中で `100vw` に広げた要素はずらせない。shadow root の中の変化は、列の位置に一度でも現れたものだけを監視する。`frame.js` は再注入されるので、IIFE の外に束縛を作らない。

アイコンは Google Favicon Service から取り、幅が `SIDEBAR_FAVICON_MIN_SIZE` 未満のときだけ background がサイト本体の `/apple-touch-icon.png` を取得する（Google の画像は、要求寸法を上げても大きくならない）。結果は「無かった」ことも含めて Cache Storage の `site-icons` に持ち（あり30日・なし7日）、列が不要になったら消す。保存先を作る `caches.open` と書き込みは `syncSidebar()` と同じ列に並べ、読み取りは `open` を使わない（`caches.match`）。消した後の書き戻しや、空の保存先の作り直しを防ぐため。IP アドレスと `.local` など社内専用の末尾のホスト名には通信せず、サイト側の指定でそこへ飛ばされないよう転送も追わない（www を付けて一度だけ取り直す）。それでも無いサイトは、そのサイトのタブに列が出たとき `tab.favIconUrl` から取る（`frame.js` がホスト名を iframe の URL の `#` で渡し、background が `sender.tab.url` で確かめる）。サイトやページから取ったアイコンは、そのサイトのタブに列が出たとき、前に確かめた日（UTC）より後なら裏で取り直す。取れなければ今のものを残す。アイコンの URL が転送されるサイトでは、転送を追わないため替わらない。シークレットのタブでは、保存済みのものを読むだけで取得も保存もしない。SVG は参照の入れ子で描画が終わらなくなるものがあるため、単純な図形だけのものを、許した要素と属性だけで組み立て直して使う。

起動時に復元されるページは、content script の登録より先に読み込まれることがある。background はブラウザのセッションごとに一度、開いているタブへ `PING_SIDEBAR` を送り、応答の無いタブにだけ注入する。

## Storage（chrome.storage.local）

`accessToken` / `refreshToken` / `tokenExpiry` / `selectedCollection`（`{ _id, title }` か null）/ `themeMode`（auto・light・dark）/ `linkOpenMode`（newTab・current）/ `sidebarEnabled`（真偽値）/ `bookmarksCache`（`{ collectionId, savedAt, items[] }`）。
