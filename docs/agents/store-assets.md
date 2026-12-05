# ストア画像（webstore/）

Kagayoi 共通キット vitrina（`webstore/vitrina/`）が、実拡張を puppeteer の Chrome（Chrome for Testing、無ければインストール済みの Chrome。`PUPPETEER_EXECUTABLE_PATH` があれば優先）へ読み込み、9 言語のスクリーンショット4枚とタイル2種を生成する。

- `webstore/vitrina/` は正本の逐語コピーで編集しない。同期は同ディレクトリの `sync-kit.mjs --repo <このリポジトリ>`。
- 設定は `webstore/store-assets.json`、撮影前操作と Raindrop.io API の架空応答は `webstore/store-assets.steps.mjs`。ログイン済み状態は storage のダミートークン、API は Service Worker への CDP Fetch で固定応答、favicon は中立 SVG に差し替える。実トークン・実データ・他社ロゴは使わない。
- 生成は `bun webstore/vitrina/vitrina.mjs generate`（`--work-dir` 省略時は `%TEMP%\vitrina-RaindropShortcut`）。出力 `webstore/images/<locale>/screenshot-NN.png` と `tile-small.png` / `tile-marquee.png` は gitignore。検証は `bun webstore/vitrina/vitrina.mjs verify`。
- AMO のプレビュー画像は `webstore/images/ja/screenshot-01〜03.png`。
- `store-listing.txt` は Chrome Web Store 掲載情報のコピペ用。
- Chrome を起動するスクリプトを足すときは AGENTS.md のシード規則に従う。
