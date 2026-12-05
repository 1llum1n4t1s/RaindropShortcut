# ストア提出前の検証

## 目的

実際に提出する ZIP/XPI が正本と一致することを確かめ、検証していないファイルを提出しない。

## 流れ

- `scripts/verify-extension-package.js` が実 ZIP/XPI の版・manifest・全配布ファイルの内容を正本と照合し、SHA-256 を出力する。
- Firefox は最終 XPI の SHA-256・GUID・版を `scripts/Publish-Amo.ps1` へ渡し、同じ snapshot を照合してから HTTP で提出する。
- 検証済みハッシュと結び付かない既存の `.amo-upload-uuid` は再利用せず停止する。AMO が後で署名・再包装する配信物は、提出物とは別に識別する。
- Chrome Web Store は `publish.yml` が下書きのアップロードまでを行い、申請は `cws-submit.yml` を手動で実行する。
- 通信断や不明な応答を成功として扱わない。

手順の詳細は [AGENTS.md](../../AGENTS.md) を参照する。
