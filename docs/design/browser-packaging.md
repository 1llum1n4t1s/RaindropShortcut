# ブラウザ差分と配布物

## 目的と責務

1つの `manifest.json` で Chrome（Service Worker）と Firefox 128 以降（event page）を配布する。配置は `scripts/stage-extension.js` に一本化し、手動と CI で共有する。

## 方式

- 正本は Chrome 向けの `background.service_worker`。Chrome は `background.scripts` を併記すると警告を出すため、Firefox 向けの `background.scripts` は配布時だけ注入する。注入する配列は `src/shared/ui-localizer.js`・`src/lib/actions.js`・`src/background/background.js` の順で、先に読まれるのでグローバル定数と `Localizer` が background より前に定義される。background は `importScripts` が存在するとき（Chrome）だけ、`ui-localizer.js` と `actions.js` を読む。
- `actions.js` は popup の `<script>` と background の両方から読むため、ES module にせずグローバル定数とする。
- manifest の公開鍵 `key` は、ローカル読み込みで拡張 ID と OAuth redirect URI を本番と一致させるために保持し、配布時に除去する。
- 出力先は未作成または空でリンクではないディレクトリに限る。許可リスト方式で、manifest（`key` を除去）・PNG アイコン（16/48/128）・`_locales/`（9言語の文言辞書）・`src/` だけを置く。開発依存やストア画像は含めない。

## テスト

`tests/` は `node:test` 形式のテストを Bun の互換ランナーで実行し、キャッシュ、セッション競合、トークン再試行、popup の世代管理と操作、左端のアイコン列（Chrome に拡張機能を読み込む）、問い合わせ・プライバシー契約を確認する。実際の OAuth、権限の確認画面、Firefox での動作は手動確認が必要である。
