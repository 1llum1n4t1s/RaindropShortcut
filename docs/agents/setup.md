# セットアップとパッケージ作成

1. Raindrop.io 開発者コンソール（https://app.raindrop.io/settings/integrations）でアプリを作り、`chrome.identity.getRedirectURL()` の値をリダイレクト URI に登録する。
2. `src/background/background.js` の `OAuthClients`（Chrome と Firefox の2組）に `CLIENT_ID` / `CLIENT_SECRET` を設定する。
3. `bun run deps && bun --bun run build` でアイコンとストア画像を生成する。
4. Chrome は `chrome://extensions` の開発者モードで読み込む。Firefox は `docs/agents/cross-browser.md` の手順で `firefox-build/` を構築して読み込む。

配布 ZIP は `pwsh -ExecutionPolicy Bypass -File zip.ps1`（または `bash zip.sh`）で作る。どちらも `deps`・`sync:support`・アイコン生成の後、`scripts/stage-extension.js <空の出力先> chrome` で配置したものを `raindrop-shortcut.zip` にまとめる（除外リストは持たない）。含まれるのは、`key` を除いた `manifest.json`、`icons/icon-{16,48,128}.png`、`_locales/`、`src/`（`.DS_Store`・`.swp`・`~` 終わりを除く）だけで、`scripts/`・`webstore`・`node_modules`・`package*.json`・`icons/icon.svg` は許可リスト方式のため入らない。

ブラウザ統合の最終確認は、拡張機能を読み込んでの手動テストで行う。
