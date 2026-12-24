# 依存の固定復元と脆弱性対策

- 依存の復元は `bun run deps`（`scripts/Install-Dependencies.mjs`）を使う。lock の欠落・破損を拒否し、postinstall まで Bun で実行する。通常の `bun install` へ戻さない。
- `bun audit` で lock 全体を監査できる。Dependabot の更新 PR は維持し、Dependency validation で検証する。
- 暫定対応:
  - minimatch は 11.0.4 以降、multimatch は named import 対応の 8 系へ override する。
  - ESLint 設定の ESM 経路は @eslint/eslintrc@3.3.7 と @eslint/config-array@0.21.2 の最小 import patch で互換性を保つ。
  - web-ext の FileFilter は Windows で windowsPathsNoEscape が必要。10.9.0 は本体が指定するため、`package.json` と `patches/` に残る 10.8.0 向けパッチは適用されない。
  - deepmerge 4.3.1（CVE-2026-93753）は公式修正版が無いため、`patches/deepmerge@4.3.1.patch` を Bun の patchedDependencies で適用する。公式修正版の採用時に要否を再確認する。
- `bun run test:dependencies` が web-ext → addons-linter の実解決先で攻撃入力と通常 API を検証する。
- バージョンベースの `bun audit` 警告は残る。警告を除外したり成功扱いにしない。
