# 変更履歴

Git のバージョン記録・コミット差分と既存の変更履歴をもとに、確認できた版ごとの変更点をまとめています。「Git 記録日」は公開日ではありません。番号の欠番だけから未確認のリリースは補っていません。

## [Unreleased]

## [1.1.1] — Git 記録日: 2026-12-28

1.1.0 は提出前の検証で止まり、ストアには公開していません。1.1.0 に入れる予定だった変更は、すべてこの版に含みます。

- 選択中のコレクションを Web ページの左端にアイコンで縦に並べるオプションを追加（既定はオフ。オンにするときだけ全サイトへのアクセス許可を求める）
- YouTube のように画面へ固定されたヘッダーやメニューを持つサイトでも、アイコン列と重ならないように配置
- アイコン列が収まらないとき、上下にスクロールするボタンを表示
- アイコン列で、Google から小さい favicon しか得られないサイトは、サイト本体の高解像度アイコンを表示。それも無いサイトは、開いたときにそのページのアイコンを取れれば表示。サイトから取ったアイコンは、そのサイトを開いたときに1日1回まで取り直す
- 一覧の受信中に通信が切れたとき、「読み込みに失敗しました」ではなく「ネットワークに接続できません」と案内するように修正

## [1.0.21] — Git 記録日: 2026-12-25

- 一覧の見出しから、設定画面を開かずにコレクションを切り替えられるように改善
- 開いてすぐ検索でき、Enter で先頭の結果を開き、矢印キー・Home・End・「/」で移動できるように改善
- 検索欄に消去ボタンを追加し、検索したときに一覧の先頭へ戻るように修正
- 読み込みに失敗したときに再試行ボタンを表示し、検索すると「ブックマークがありません」に変わる不具合を修正
- 空・該当なし・エラーの案内が画面の下端に表示される不具合を修正
- 画面の切り替えや一覧の更新でフォーカスが失われる不具合を修正し、選択状態・検索結果・エラーを支援技術へ通知
- 件数の多いコレクション（約6,000件以上）が Raindrop.io の通信回数の上限で読み込めない不具合を修正
- 取得中にブックマークが追加されると、同じ項目が2つ並んだり末尾の項目が抜けたりすることがある不具合を修正
- 対応する Chrome を 114 以降に変更（古い Chrome には更新が配信されず、今の版のまま使えます）
- 裏の更新中に検索して該当がないと、案内が出ず空白になる不具合を修正
- 開いた直後にログイン画面が一瞬見える不具合と、Web フォントの取得が終わるまで表示が待たされる問題を修正
- お問い合わせの送信時に、ブラウザと OS の種類・バージョン、CPU アーキテクチャを添付し、添付する内容をフォームに表示（Firefox では許可した場合のみ添付し、拒否しても送信可能）
- お問い合わせ画面の内側で押してマウスを外側で離したときに、画面が閉じてしまう不具合を修正
- お問い合わせの入力途中でポップアップが閉じても、開き直すと下書きと確認コードの入力段階を復元するように改善
- 確認コードを打ち間違えても、コードの再送なしで入力し直せるように改善

## [1.0.20] — Git 記録日: 2026-12-06

- ポップアップの過剰な装飾（グラデーション・発光・アニメーション）を外し、文字サイズと余白を整理
- 設定画面の評価ボタンから星の飾りを外し、お問い合わせフォームの配色・角丸・余白を調整

## [1.0.19] — Git 記録日: 2026-11-16

- 表示言語を日本語のほか、英語・簡体字中国語・繁体字中国語・韓国語・スペイン語・フランス語・ドイツ語・ポルトガル語（ブラジル）の9言語に対応（ブラウザの表示言語に合わせて切り替わり、拡張機能内でも切り替え可能）
- アイコンをガラス調の新しいデザインに変更
- ストア掲載の説明文と画像を9言語分用意

## [1.0.18] — Git 記録日: 2026-11-01

- ログアウトとコレクション取得の完了が重なった際に、旧アカウントの取得結果を返さないよう修正

## [1.0.17] — Git 記録日: 2026-10-22

- ブックマークとコレクションをキーボードの Enter / Space で選択できるように改善
- 大量のブックマーク取得時の配列コピーと、一覧再描画時のクリック処理の重複を削減
- 画像生成に失敗した場合は配布ファイル作成を停止するよう修正
- Chrome / Firefox の配布準備と AMO 連携処理を共通化
- 操作方法・トラブルシューティング・設計文書を整備

## [1.0.16] — Git 記録日: 2026-08-30

- 問い合わせ導線とプライバシー開示を整備
- 認証とキャッシュの競合を防止
- プライバシーポリシーにお問い合わせフォームの取り扱いを追記
- 設定画面に Kagayoi Support のお問い合わせフォームを追加
- Node依存関係を更新 (#5)
- Puppeteerの公開直後制限を版指定で除外

出典: [版の記録](https://github.com/1llum1n4t1s/RaindropShortcut/commit/0cd8cf975b0eab8224065dce3658c28c81cb36f5) / [変更差分](https://github.com/1llum1n4t1s/RaindropShortcut/compare/1b8206c3829a3110904b538d62b4eb8deaaacdc8...0cd8cf975b0eab8224065dce3658c28c81cb36f5)。

## [1.0.15] — Git 記録日: 2026-08-15

- ブックマークを事前取得して定期更新
- Puppeteerを25.7.0へ更新
- bump actions/checkout from 4.2.2 to 7.0.1 (#3)
- bump actions/setup-node from 4.1.0 to 7.0.0 (#2)
- bump pnpm/action-setup from 4.3.0 to 6.0.10 (#1)

出典: [版の記録](https://github.com/1llum1n4t1s/RaindropShortcut/commit/1b8206c3829a3110904b538d62b4eb8deaaacdc8) / [変更差分](https://github.com/1llum1n4t1s/RaindropShortcut/compare/828cefa6df0a50c7ea843dcad3ac5d3e33ef0c35...1b8206c3829a3110904b538d62b4eb8deaaacdc8)。

## [1.0.14] — Git 記録日: 2026-08-09

- アカウント境界のローカル状態漏洩とコレクション多段ネスト欠落を修正
- web-ext と puppeteer を最新パッチ・マイナー版へ更新
- ランディングページを追加

出典: [版の記録](https://github.com/1llum1n4t1s/RaindropShortcut/commit/828cefa6df0a50c7ea843dcad3ac5d3e33ef0c35) / [変更差分](https://github.com/1llum1n4t1s/RaindropShortcut/compare/00ecb3d94c02fc3a3a89d3192126961a34c95bca...828cefa6df0a50c7ea843dcad3ac5d3e33ef0c35)。

## [1.0.13] — Git 記録日: 2026-07-24

- 性能改善とエラー処理・表示の整理 (opop)
- pnpm へ移行し依存を更新 (chrome-webstore-upload-cli v4 対応)
- Chrome 拡張機能画面の 'background.scripts' 警告を解消

出典: [版の記録](https://github.com/1llum1n4t1s/RaindropShortcut/commit/00ecb3d94c02fc3a3a89d3192126961a34c95bca) / [変更差分](https://github.com/1llum1n4t1s/RaindropShortcut/compare/aec634689304a1eac3b65729c387e253eefa7aff...00ecb3d94c02fc3a3a89d3192126961a34c95bca)。

## [1.0.12] — Git 記録日: 2026-05-20

- Firefox 版 OAuth ログイン不可を修正

出典: [版の記録](https://github.com/1llum1n4t1s/RaindropShortcut/commit/aec634689304a1eac3b65729c387e253eefa7aff) / [変更差分](https://github.com/1llum1n4t1s/RaindropShortcut/compare/f1a4257c5e2d1b692e6c165f4d9967367b3dc717...aec634689304a1eac3b65729c387e253eefa7aff)。

## [1.0.11] — Git 記録日: 2026-05-16

- Firefox AMO 対応 (Manifest V3 両ブラウザ化 + API 経由メタデータ反映)

出典: [版の記録](https://github.com/1llum1n4t1s/RaindropShortcut/commit/f1a4257c5e2d1b692e6c165f4d9967367b3dc717) / [変更差分](https://github.com/1llum1n4t1s/RaindropShortcut/compare/811fd0866410b6516dddc7510f541f5aaff45e66...f1a4257c5e2d1b692e6c165f4d9967367b3dc717)。

## [1.0.10] — Git 記録日: 2026-05-10

- ポップアップ UI を雨上がりブルー (Rain Blue) のモダンデザインに全面刷新

出典: [版の記録](https://github.com/1llum1n4t1s/RaindropShortcut/commit/811fd0866410b6516dddc7510f541f5aaff45e66) / [変更差分](https://github.com/1llum1n4t1s/RaindropShortcut/compare/2ad9bdcace34189cd78e5c330bacb00c3d988718...811fd0866410b6516dddc7510f541f5aaff45e66)。

## [1.0.9] — Git 記録日: 2026-05-03

- ポップアップ UI を IBM Plex Sans JP ベースのエディトリアル系デザインに刷新

出典: [版の記録](https://github.com/1llum1n4t1s/RaindropShortcut/commit/2ad9bdcace34189cd78e5c330bacb00c3d988718) / [変更差分](https://github.com/1llum1n4t1s/RaindropShortcut/compare/17f0c483a4eae76b23ea31a8a470ec4557e5b68c...2ad9bdcace34189cd78e5c330bacb00c3d988718)。

## [1.0.8] — Git 記録日: 2026-04-20

- manifest に key フィールドを追加して開発版 Extension ID を本番と一致化

出典: [版の記録](https://github.com/1llum1n4t1s/RaindropShortcut/commit/17f0c483a4eae76b23ea31a8a470ec4557e5b68c) / [変更差分](https://github.com/1llum1n4t1s/RaindropShortcut/compare/baf20c294fed5be10e6229af2a052fd94fef6ed3...17f0c483a4eae76b23ea31a8a470ec4557e5b68c)。

## [1.0.7] — Git 記録日: 2026-04-19

- OAuth の CSRF 防止、認証更新の競合、通信タイムアウトを改善し、通信障害と認証切れを区別。
- コレクション整理とブックマークのページ取得を効率化。

出典: [版の記録](https://github.com/1llum1n4t1s/RaindropShortcut/commit/baf20c294fed5be10e6229af2a052fd94fef6ed3) / [変更差分](https://github.com/1llum1n4t1s/RaindropShortcut/compare/7ce2e094a329b078e4c65733cded008b65a5380a...baf20c294fed5be10e6229af2a052fd94fef6ed3)。

## [1.0.6] — Git 記録日: 2026-04-14

- ブックマーク全件一括読み込みに変更

出典: [版の記録](https://github.com/1llum1n4t1s/RaindropShortcut/commit/7ce2e094a329b078e4c65733cded008b65a5380a) / [変更差分](https://github.com/1llum1n4t1s/RaindropShortcut/compare/300ba0897b03d4fdea8857cc0ea1eddb6c6869cb...7ce2e094a329b078e4c65733cded008b65a5380a)。

## [1.0.4] — Git 記録日: 2026-03-19

- コレクション・ブックマーク名前順ソート、リンク開き方オプション追加
- コード最適化: MV3ネイティブPromise化、不要コピー・フィールド除去
- 高さ調整
- ビルド成果物 raindrop-shortcut/ を .gitignore に追加

出典: [版の記録](https://github.com/1llum1n4t1s/RaindropShortcut/commit/300ba0897b03d4fdea8857cc0ea1eddb6c6869cb) / [変更差分](https://github.com/1llum1n4t1s/RaindropShortcut/compare/ab8ef8c4bf813657b0488d6582e3422a55287504...300ba0897b03d4fdea8857cc0ea1eddb6c6869cb)。

## [1.0.2] — Git 記録日: 2026-03-19

- スピナーバグ修正と差分レンダリング最適化

出典: [版の記録](https://github.com/1llum1n4t1s/RaindropShortcut/commit/ab8ef8c4bf813657b0488d6582e3422a55287504) / [変更差分](https://github.com/1llum1n4t1s/RaindropShortcut/compare/f6eb7dbc17aaafa8a0d8d62ceebcd89620c34448...ab8ef8c4bf813657b0488d6582e3422a55287504)。

## [1.0.0] — Git 記録日: 2026-03-19

- Chrome拡張機能の全ソースコードとストア申請素材を追加

出典: [版の記録](https://github.com/1llum1n4t1s/RaindropShortcut/commit/f6eb7dbc17aaafa8a0d8d62ceebcd89620c34448)。
