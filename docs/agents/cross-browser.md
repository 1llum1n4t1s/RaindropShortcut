# Chrome / Firefox 両対応

`manifest.json` の正本は Chrome 向け（`service_worker` のみ）。Firefox 固有の差分は配布物の構築時に注入する。

- `browser_specific_settings.gecko` に Firefox の extension id と `strict_min_version: "128.0"`、`data_collection_permissions` を持つ。Chrome は無視する。申告内容は送信データと一致させる（境界は [support-contact.md](../design/support-contact.md)）。
- `minimum_chrome_version` は `114`。popup が使う Popover API の下限で、古い Chrome へ更新を配らないために置く。
- `background.scripts` は正本に置かない（Chrome が MV2 用警告を出すため）。`scripts/stage-extension.js <出力先> firefox` が `['src/shared/ui-localizer.js','src/lib/actions.js','src/background/background.js']` を注入する。AMO は `service_worker` 単独を拒否する。
- `background.js` の `importScripts` は `typeof importScripts === "function"` で守る（Firefox の event page では存在しない）。
- `manifest.json` の `key`（ローカル読み込みで本番と同じ Extension ID にする公開鍵）は、配布物から `stage-extension.js` が除去する。`zip.ps1` / `zip.sh` も同様。
- `src/lib/actions.js` は popup の `<script>`、background の `importScripts()`、Firefox の `background.scripts` から読まれる。モジュール構文を使わず、グローバル定数を `Object.freeze` で定義する従来形式を保つ。
- ローカルの Firefox 確認は、出力先が未作成または空であることを確かめて `bun scripts/stage-extension.js firefox-build firefox` で構築し、`about:debugging#/runtime/this-firefox` から `firefox-build/manifest.json` を一時読み込みする。
