# お問い合わせ部品と外部通信

## 目的と責務

`src/shared/` は `@kagayoi/support-extension` の逐語コピーで、設定画面にお問い合わせと評価のボタンを置く。編集せず、更新は同期ツールで行う。

## 境界

- 問い合わせは `support.kagayoi.com` の別サービスへ送る。Raindrop.io の認証とは独立している。
- セッションは `window.localStorage` の `kagayoi-support-session` に保持する。Raindrop.io のログアウトでは削除しない。
- Firefox のデータ申告は、本人識別情報・認証情報を必須、問い合わせ本文を任意とする。部品が送信前に任意データの許可を求める。
- favicon はドメイン名を Google Favicon Service へ送り、フォントは Google Fonts から取得する。フォントが取得できない場合はシステムフォントにフォールバックする。
- 保存先と送信データの詳細は [プライバシーポリシー](../privacy-policy.md) を正本とする。
