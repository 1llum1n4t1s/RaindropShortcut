# Chrome Web Store への公開

アップロードと審査申請は別 workflow に分かれている。

1. `main` を push してから、同じ commit に軽量タグ `vx.y.z` を付けて push する。`publish.yml` が提出前に `bun --bun run test` を通し、ZIP を `scripts/verify-extension-package.js` で検証して、`scripts/Publish-Cws.ps1 -Stage Upload`（PowerShell 7）で下書きにアップロードする。申請はしない。
2. Dashboard でロケール別の掲載画像などを整え、下書き保存する（新ロケールの画像欄はアップロード後でないと出ない）。
3. `gh workflow run cws-submit.yml -f version=x.y.z --ref vx.y.z` で `-Stage Publish` を実行し、申請する。

## 申請の条件（cws-submit.yml）

- 実行 ref が `main` の祖先の軽量タグ `v<version>` で、manifest の版が入力と一致する。
- `publish.yml` の直近のアップロード成功 run（ステップ名 `Chrome Web Store にアップロード（下書き）`）が同じ commit・同じタグから起動している。
- 同版が申請済み・公開済み（PENDING_REVIEW / STAGED / PUBLISHED / PUBLISHED_TO_TESTERS）なら再送せず成功終了する。別版の審査中、より新しい版の存在、直近アップロードの進行中・失敗、状態不明は停止する。
- Dashboard で手動アップロードした下書きなど、同じ commit のアップロード成功 run が無い場合は申請されないので、Dashboard から手動で申請する。

## 注意

- 両 workflow は同じ concurrency group で直列化される。APIに upload と publish の原子的な CAS が無いため、提出中は Dashboard や他の手動公開操作を並行しない。
- 重複・通信断・不明な応答を成功として扱わず、ストア状態を確認してから再開する。公開専用の npm CLI は使わない。
- `Publish-Cws.ps1` を変更したら、HTTP fixture（`scripts/Test-PublishCws.ps1`）で成功・版/ID 不一致・upload 失敗・publish 拒否を確認する。
- 認証 secret・publisher/item ID を維持し、GitHub Actions は SHA 固定を保つ。
