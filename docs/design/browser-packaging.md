# ブラウザ差分と配布物

## 目的と責務

1つの `manifest.json` で Chrome（Service Worker）と Firefox 128 以降（event page）を配布する。配置は `scripts/stage-extension.js` に一本化し、手動と CI で共有する。

## 方式

- 正本は Chrome 向けの `background.service_worker`。Chrome は `background.scripts` を併記すると警告を出すため、Firefox 向けの `background.scripts` は配布時だけ注入する。共有定数 `src/lib/actions.js` を先頭に置き、`importScripts` は存在するときだけ呼ぶ。
- `actions.js` は popup の `<script>` と background の両方から読むため、ES module にせずグローバル定数とする。
- manifest の公開鍵 `key` は、ローカル読み込みで拡張 ID と OAuth redirect URI を本番と一致させるために保持し、配布時に除去する。
- 出力先は未作成または空でリンクではないディレクトリに限り、manifest・PNG アイコン・`src/` だけを置く。開発依存やストア画像は含めない。

## テスト

`tests/` は Node.js 組み込みテストで、キャッシュ、セッション競合、トークン再試行、popup の世代管理、問い合わせ・プライバシー契約を確認する。ブラウザ上の OAuth と画面操作は手動確認が必要である。
