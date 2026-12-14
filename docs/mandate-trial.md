# 作業の許可の試行

docs/production.md の「4. 価値の仮説」を、現行の構成で小さく試した記録。作業の許可はまだ Governance の機能ではなく、手順として行う。

## 手順

1. 開発エージェントは、作業の前に作業の許可を出す: 目的、対象のリポジトリ、触ってよいファイル、許可する変更の型、しないこと、照らし合わせ方。
2. 人間が作業の許可を承認する（差分ではなく意図を読む）。
3. 開発エージェントが作業し、ChangeSet を提案・評価する。
4. 評価で取り出された変更（AssessedChange）が、すべて許可する変更の型に収まるかを照らし合わせ、結果を報告する。外れた変更があれば、その部分だけを示す。
5. 現行のルールでは ChangeSet にもレビュー承認が要る。人間は照らし合わせの結果を見て、差分を細かく読まずに承認してよいかを判断する。

照らし合わせの結果は ChangeSet の候補に含められない（結果が候補の内容に依存するため）。各試行の結果は、次の試行の変更でこの文書に追記する。

## 試行 1: 構成案の文書の書き直し

| 項目 | 内容 |
|---|---|
| 目的 | docs/production.md を、Cloudflare Workers ＋ Durable Objects（コンテナなし）、GitHub のマージの事実による `merge` 証明、管理用の入口の分離、価値の仮説、DomainTrail への依存に合わせて書き直す |
| 対象 | `governance` |
| 触ってよいファイル | `docs/production.md`（書き直し）、`docs/mandate-trial.md`（新規） |
| 許可する変更の型 | 上の 2 ファイルへの `implementation` の作成・更新だけ |
| しないこと | モデル、コード、テスト、Policy、docs/design.md の変更 |
| 照らし合わせ方 | 評価で取り出された変更がすべて上の型に収まるか |
| 承認 | 人間の管理者（owner）が作業の前に承認した |

### 試行の前に分かったこと

- 現行の評価は、文書を実装と同じ `implementation` に分類する。文書だけの変更とコードの変更を、変更の型では区別できない。照らし合わせはファイルのパスで補う。分類の細分化は Governance 側の改善候補。

### 結果

- ChangeSet `cs_mxmyk9exfbf0bab300`（候補 8caa5b5）。評価で取り出された変更は `implementation` の作成 2 件（`docs/mandate-trial.md`、`docs/production.md`）だけで、**すべて許可どおり**。阻害要因なし。CI（build、dependency-rules、unit-tests）は合格。
- 照らし合わせは、評価結果の変更の型・操作・パスとの突き合わせで機械的にできた（スクリプトで実施）。
- 人間（owner）は、照らし合わせの結果を報告した後に承認した。差分を読んだかどうかは確認していない。
- Committed（`exact`）。

### 分かったこと

- 文書の変更が `implementation` に分類される（試行の前に分かったこと）。パスで補った。
- 評価は base との比較なので、前の候補ですでに作った文書の書き直しも「作成」と出る。許可は「作成・更新」をまとめて許す形で書く必要がある。
- `revise_change` では題名と意図を変えられない。作業の目的が変わると、ChangeSet の題名と内容がずれる。

## 試行 2: 価値の定義の書き足し

| 項目 | 内容 |
|---|---|
| 目的 | docs/production.md の「1. 目的」に価値の定義を書き足す。試行 1 の結果をこの文書に追記する |
| 対象 | `governance` |
| 触ってよいファイル | `docs/production.md`、`docs/mandate-trial.md` |
| 許可する変更の型 | 上の 2 ファイルへの `implementation` の作成・更新だけ |
| しないこと | モデル、コード、テスト、Policy、docs/design.md の変更 |
| 照らし合わせ方 | 評価で取り出された変更がすべて上の型に収まるか |
| 承認 | 人間（owner）の「書き足して」という指示を作業の許可の承認とした。許可の内容は作業の前に人間へ示していない（試行 1 との違い） |
| 許可の変更 | 作業の途中で、価値の定義を仮説と明記し、価値検証の計画（`docs/value-validation.md`、新規）を足すことになった。owner に計画を示して合意を得たうえで、触ってよいファイルに `docs/value-validation.md` を加えた |

### 結果

- ChangeSet `cs_mxn1u3b9e435c4ef96`（候補 c4a1ab0）。変更は 3 ファイルの更新・作成だけで、**すべて（変更後の）許可どおり**。CI は合格。Committed（`exact`）。
- 許可を作業の途中で広げた。許可の外のファイルを足す前に owner の合意を得たので、照らし合わせで「許可外」は出なかった。合意を得ずに足していれば、許可外として検出された。
- owner は、承認の前に「価値の部分は検証されているか」と問い、価値の定義が言い切りの形で書かれていることが見つかった。照らし合わせは変更の型とファイルしか見ないので、**内容の正しさ（言い過ぎ）は検出できない**。作業の許可は差分のレビューの代わりではなく、範囲の確認であることが分かった。

## 試行 3: ファイル変更の影響を管理者が分類する（impact rules）

| 項目 | 内容 |
|---|---|
| 目的 | ファイル変更の impact を管理者の規則で決め、自律で入る変更が存在しうるようにする（docs/design.md 6 章） |
| 対象 | `governance` |
| 触ってよいファイル | `packages/infrastructure/src/git/discovery.ts`、`apps/backend/src/admin-cli.ts`、それらのテスト（`packages/infrastructure/src/git/impact-rules.test.ts`、`apps/backend/src/admin-cli.test.ts`、`packages/core/src/change-management/application/change-sets.test.ts`）、`docs/design.md`、`docs/mandate-trial.md`、`README.md` |
| 許可する変更の型 | 上のファイルへの `implementation` / `test` の作成・更新 |
| しないこと | ChangeSet のモデル、下限の規則（`obligations.ts`）、Policy の変更 |
| 照らし合わせ方 | 評価で取り出された変更がすべて上の型とファイルに収まるか |
| 承認 | owner が案 A（管理者がパスごとに影響を決める）を選んだことを、作業の許可の承認とした。許可の範囲は作業の開始時に owner へ示した |

### 結果

次の試行の変更で追記する。
