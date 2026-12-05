# ストア提出前の検証

## 目的

実際に提出する ZIP/XPI が正本と一致することを確かめ、検証していないファイルを提出しない。

## 流れ

- `scripts/verify-extension-package.js` が実 ZIP/XPI の版・manifest・全配布ファイルの内容を正本と照合し、SHA-256 を出力する。
- Firefox は最終 XPI の SHA-256・GUID・版を `scripts/Publish-Amo.ps1` へ渡し、同じ snapshot を照合してから HTTP で提出する。
- Firefox の XPI は `scripts/New-FirefoxArchive.ps1` が `firefox-build/` から作る。メタデータに upload UUID がある場合、XPI に `.amo-upload-uuid` や `web-ext-artifacts` が含まれる場合は、`Publish-Amo` が停止する。
- Chrome Web Store は `publish.yml` が下書きのアップロードまでを行い、申請は `cws-submit.yml` を手動で実行する。
- 通信断や不明な応答を成功として扱わない。

手順の詳細は [AGENTS.md](../../AGENTS.md) を参照する。
