# Raindrop Shortcut の設計

## 目的

Raindrop.io の保存済みブックマークを、ツールバーからコレクション単位で表示・検索する Manifest V3 拡張機能（Chrome 114 以降 / Firefox 128 以降）。編集やサーバー側検索は行わず、閲覧とリンク起動に絞る。利用方法は [README.md](README.md)、開発・配布手順は [AGENTS.md](AGENTS.md) を参照する。

## 構成要素と責務

| 要素 | 責務 |
| --- | --- |
| `src/popup/` | ログイン・メイン・設定の3画面、ローカル検索、テーマ、リンクの開き方。API は直接呼ばない。 |
| `src/background/background.js` | OAuth、トークン更新、Raindrop.io API、全件取得、キャッシュ更新。 |
| `src/lib/actions.js` | メッセージ名・ストレージキーの凍結グローバル定数。popup と background が共有する。 |
| `src/sidebar/` | Web ページ左端のアイコン列（任意）。content script `frame.js` が拡張ページ `sidebar.html` を iframe で置き、ページの余白と、画面基準で配置された要素の位置を列の幅だけずらす（方式と制約は [docs/agents/architecture.md](docs/agents/architecture.md)）。 |
| `src/shared/` | Kagayoi Support の問い合わせ部品と UI 言語切替 `ui-localizer.js`（逐語コピー）。 |
| `scripts/`、`webstore/` | 配布物の配置・検証、ストア連携、掲載画像。実行時には使わない。 |

## 詳細

- 認証、トークン更新、通信失敗の扱い: [docs/design/oauth-and-tokens.md](docs/design/oauth-and-tokens.md)。client secret を popup に出さず、通信断とログアウトを区別する。
- コレクション・ブックマークの並列取得とローカル検索: [docs/design/bookmark-fetching.md](docs/design/bookmark-fetching.md)。
- 保存内容、5分キャッシュ、セッション世代による競合防止: [docs/design/bookmark-cache.md](docs/design/bookmark-cache.md)。
- お問い合わせ部品と外部通信の境界: [docs/design/support-contact.md](docs/design/support-contact.md)。
- Chrome / Firefox の manifest 差分と配布物の配置: [docs/design/browser-packaging.md](docs/design/browser-packaging.md)。
- 提出物の検証と AMO / CWS への提出: [docs/design/release-verification.md](docs/design/release-verification.md)。

## 全体の不変条件

- popup は background へのメッセージ経由でのみデータを得る。
- 全サイトの権限は、左端のアイコン列を有効にした間だけ持つ。ページの本文は読まない。
- ログアウトや認証失効後に、古い非同期処理がトークンやキャッシュを復元しない。
- 配布物は検証済みの ZIP/XPI だけを提出する。
