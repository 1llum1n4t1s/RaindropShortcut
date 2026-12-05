# Firefox AMO への提出と掲載情報

## 提出

`.github/workflows/publish.yml` の firefox job が行う。`web-ext sign` は使わない。

1. `stage-extension.js firefox-build firefox` で配置し、`scripts/New-FirefoxArchive.ps1` で XPI を作る。
2. `scripts/verify-extension-package.js` で版・構成・SHA-256 を検証する。
3. `scripts/Publish-Amo.ps1`（PowerShell 7.2 以上、`Amo-Http.psm1` で JWT 生成と 429 再試行）が、同じ XPI を `-ExpectedSha256` で照合して HTTP 提出する。全ページの非公開 listed 版を検査し、upload 検証、GUID への PUT 受付応答まで確認する。保存 UUID の再利用・重複・不明な受付結果は停止する。

CI 成功は審査完了を意味しない。手動で行う場合も同じ手順（`Publish-Amo.ps1`）を使う。`.amo-metadata.json` の license は `version.license`（nested）で渡す（top-level だと listed 版で必須エラー）。

## 掲載情報

- `pwsh -NoProfile -File scripts/Update-AmoListing.ps1`: AMO API v5 で name / summary / description / support_url / privacy_policy を反映する。文言の正本は `webstore/amo-listing.json` と日本語 privacy 文書。`-DryRun` は外部接続しない。
- privacy_policy は専用の `/eula_policy/` への PATCH が必須（`/addon/` 本体では 200 が返るが反映されない）。
- locale は BCP 47（`en` ではなく `en-US`）。`default_locale` を変えるときは同じ body に新 default locale の `name` を含める。description は markdown 対応、summary は plain text。
- 画像は `scripts/Update-AmoPreviews.ps1`（`-Check` は現状取得のみ）。新画像3枚すべての受付後に旧画像を削除する。途中拒否は旧画像を維持して停止する。DELETE / POST の rate limit が非常に重く（1時間超の待ちがある）、実運用は Developer Hub の手動アップロードを勧める。
