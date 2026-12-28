# ブックマークキャッシュとセッション保護

## 目的と責務

popup を開いた瞬間に一覧を出し、ログアウト後に古い取得結果が復活しないようにする。

## 保存内容

`chrome.storage.local` に `selectedCollection`（`{ _id, title }`、未選択は「すべて」）、`themeMode`（`auto/light/dark`、既定は OS 追従）、`linkOpenMode`（`newTab/current`、既定は新しいタブ）、`sidebarEnabled`（左端のアイコン列、既定はオフ）、`bookmarksCache`（`{ collectionId, savedAt, items }`）を持つ。item は `_id/title/link/domain` のみ。

## データフロー

- 選択 ID が一致するキャッシュを即時表示する。`savedAt` から5分未満なら popup からの再取得を省く。古くても表示は残したまま再取得するため、5分は削除期限ではない。
- background はブラウザ起動、インストール、選択変更、5分間隔の `chrome.alarms` でも更新する。起動時に alarm の存在を確認する。
- キャッシュ保存が容量などで失敗しても、取得結果は呼び出し元へ返す。

## 不変条件

- 同一セッション・同一コレクションの並行取得は Promise を共有する。
- background はセッション世代を検査し、ストレージ変更を直列化する。ログアウト前から続く処理が、新しいセッションのトークンやキャッシュを復元してはならない。
