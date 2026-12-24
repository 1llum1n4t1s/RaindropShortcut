# AGENTS.md

Raindrop Shortcut は Chrome / Firefox 拡張機能（MV3）。Raindrop.io の特定コレクションのブックマークを一覧表示する。UI は 9 言語（`_locales` + `chrome.i18n` + `src/shared/ui-localizer.js`、en が正本）。

## コマンド

```bash
bun run deps                 # 依存の固定復元（bun install を直接使わない）
bun --bun run build          # sync:support + アイコン + ストア画像
bun --bun run test           # node:test 互換テスト
```

最終確認は拡張機能を読み込んだ手動テスト。

## 必須ルール

- **Chrome を起動するスクリプトはシード必須**: 起動前に user-data-dir の `Local State` へ `{"password_manager":{"os_password_blank":false,"os_password_last_changed":"9223372036854775000"}}` を書く（書かないと並列起動で Windows アカウントがロックされる）。`scripts/chrome-profile-seed.mjs` の `createSeededProfile()` / `seedChromeProfile()` を使い、userDataDir 未指定の起動は作らない。
- `src/lib/actions.js` は従来スクリプト形式（グローバル定数を `Object.freeze`）を保ち、ES module 化しない。
- OAuth 認証情報は `src/background/background.js` の `OAuthClients` に集約し、popup に出さない。API 呼び出しは全て background 経由。
- `src/shared/ui-localizer.js`、Kagayoi サポート同梱物、`webstore/vitrina/` は逐語コピーなので編集しない。
- `manifest.json` の `key` は残す（配布物からは `scripts/stage-extension.js` が除去）。
- 公開は `main` の commit に付けた軽量タグ `v<X.Y.Z>` を `git push origin v<X.Y.Z>` で push して起動する（`git push --tags` 禁止）。版更新は `/vava` で `manifest.json`・`package.json` を同期し、`bun install --lockfile-only` で `bun.lock` を整合させる。
- 公開 workflow の認証 secret・publisher/item/GUID を維持し、GitHub Actions は SHA 固定を保つ。

## 詳細（変更前に読む）

- 通信・認証・キャッシュ・Storage の変更前に [architecture.md](docs/agents/architecture.md)
- manifest・background・Firefox 対応の変更前に [cross-browser.md](docs/agents/cross-browser.md)
- AMO 提出・掲載情報の変更前に [amo-publishing.md](docs/agents/amo-publishing.md)
- CWS 公開・申請の変更前に [cws-publishing.md](docs/agents/cws-publishing.md)
- ストア画像・掲載文の変更前に [store-assets.md](docs/agents/store-assets.md)
- 依存・lock・脆弱性対応の変更前に [dependency-security.md](docs/agents/dependency-security.md)
- 初期設定・ZIP 作成の前に [setup.md](docs/agents/setup.md)
