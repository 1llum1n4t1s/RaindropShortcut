# 開発依存のセキュリティ検証

## 目的

`web-ext → @devicefarmer/adbkit → node-forge` の脆弱性 [GHSA-86w9-cpqp-85rv](https://github.com/advisories/GHSA-86w9-cpqp-85rv) を、上流の修正版で解消した状態に保つ。RSA 署名検証が余分な ASN.1 要素を受理する問題で、修正版 1.4.2 を lock file で解決する。以前の暫定パッチは撤去した。

## 検証

`bun --bun run test` の先頭で `scripts/verify-node-forge.js` が web-ext から実際に解決される依存を読み、一時鍵と合成データだけで正常署名、RSA-PSS、不正な DigestInfo の拒否を確認する。秘密鍵の保存や外部送信は行わない。

## 影響範囲

node-forge は配布物に含まれない。呼出しは adbkit の TCPUSB ブリッジにあり、既存の build / lint / sign は使わない。移行はアプリの権限・保存データ・配信方式を変えない。
