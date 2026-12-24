# 依存の固定復元と脆弱性対策

- 依存の復元は `bun run deps`（`scripts/Install-Dependencies.mjs`）を使う。lock の欠落・破損を拒否し、postinstall まで Bun で実行する。通常の `bun install` へ戻さない。
- `bun audit` で lock 全体を監査できる。Dependabot の更新 PR は維持し、Dependency validation で検証する。
- 監査の警告を除外したり成功扱いにしない。公式修正版が無い場合だけ `overrides` / `patchedDependencies` で対処し、理由と外す条件をここに書く。
- 配布物の検証（`scripts/verify-extension-package.js`）が使う `jszip` は直接の開発依存にする。AMO の提出と XPI の作成は自前のスクリプトで行うため、`web-ext` は依存に入れない。
