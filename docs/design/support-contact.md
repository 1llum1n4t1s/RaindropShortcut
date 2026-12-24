# お問い合わせ部品と外部通信

## 目的と責務

`src/shared/` は共通部品の逐語コピーで、`kagayoi-support-*` が設定画面にお問い合わせと評価のボタンを置き、`ui-localizer.js` が UI 言語の切替を担う。編集せず、サポート部品の更新は `bun run sync:support`（`@kagayoi/support-extension` の同期ツール）で行う。

## 境界

- 問い合わせは `support.kagayoi.com` の別サービスへ送る。Raindrop.io の認証とは独立している。
- セッションは `window.localStorage` の `kagayoi-support-session` に保持する。`kagayoi-contact-popup` が内側のフォームへ `storage="local"` を渡すため、ポップアップを閉じても有効期限まで残る。Raindrop.io のログアウト処理はこのキーを削除しない。
- 確認コードをメールで見る間にポップアップが閉じるため、入力中の下書きはメモリ上の `chrome.storage.session` にだけ保存する。ディスクに残る保存先は使わず、確認コードと認証トークンは含めない。送信成功で消し、別のアカウントで認証されていた場合は復元しない。
- 部品は問い合わせにブラウザ・OS の種類とバージョン、CPU アーキテクチャを添付し、送信前にフォームへ表示する。不具合調査に使う情報に限り、端末の識別につながる値は取らない。
- Firefox のデータ申告は、本人識別情報・認証情報を必須、問い合わせ本文（`personalCommunications`）と環境情報（`technicalAndInteraction`）を任意とする。部品が送信前に許可を求め、拒否されると本文を含む送信は中止する。環境情報だけを尋ねて拒否された場合は、添付せずに送る。
- favicon はドメイン名を Google Favicon Service へ送り、フォントは Google Fonts から取得する。フォントが取得できない場合はシステムフォントにフォールバックする。
- 保存先と送信データの詳細は [プライバシーポリシー](../privacy-policy.md) を正本とする。
