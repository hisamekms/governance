# Governance — 設計（現行）

この文書は現在のリポジトリの状態を説明する。履歴ではなく現行設計のみを書く（変更の経緯は git log）。

## 1. 責務の境界

| 層 | 担当 | ここでやらないこと |
|---|---|---|
| DomainTrail | 業務モデル（Context / Aggregate / Invariant / Event…）。`models/` が正本 | Governance は DT の概念を再定義しない。DT の要素は `dt show` から読むだけ |
| Governance（本リポジトリ） | Definition Type、Representation、Schema、Policy、Binding、DT 以外の型付き定義、ChangeSet、承認、証跡 | 実行（ビルド・マージ・デプロイ）はしない |
| wadachi / CI / 人間 | 実行。候補リビジョンの作成、テスト実行、マージ | 承認や検証結果の自己申告は受け付けない |

## 2. 構成（モジュラーモノリス）

```
packages/contracts        公開契約（TypeBox → JSON Schema 2020-12）。内部にも DomainTrail にも依存しない
packages/core/src
  definition/{domain,application}         Definition Type・Schema・型付き定義
  governance/{domain,application}         Scope・Policy・Binding・解決（束）・緩和検出
  change-management/{domain,application}  ChangeSet（DT 生成コードで状態遷移）・義務導出・評価・ユースケース
  generated/domaintrail                   models/ から dt generate ts（手で編集しない）
  shared                                  canonical JSON、エラー型
  testing                                 インメモリのテスト用アダプタ（テストからのみ参照可）
packages/infrastructure   SQLite・Ajv・Git 差分取得・DomainTrail モデル読取・dt check 検証器
apps/backend              合成ルート、HTTP API、トークン認証、管理 CLI（帯域外）
apps/mcp                  MCP サーバ（HTTP API の薄いクライアント。DB に触れない）
apps/web/public           最小管理 UI（静的、API のみ使用）
models/                   Governance 自身の DomainTrail モデル（ChangeSet、Policy・Binding のライフサイクル）
```

依存規則は `.dependency-cruiser.cjs` で静的に検査する（CI の `npm run lint:deps`）:
domain は純粋（application・infra・Node API に依存しない）／他 BC の domain に入らない／他 BC は `index.ts` 経由のみ／core はアダプタに依存しない／contracts は独立／MCP は core・infra・DB に依存しない／循環禁止。

## 3. 定義と表現

- **Definition Type** = subject × semantics × representation（`typed-json` か `domaintrail`）。DT 表現の型（`business.*`）は DT モデルが正本で、Governance には保存できない（評価時にブロッカー）。
- **型付き定義**は TypeBox で書いた Schema（JSON Schema 2020-12）を Ajv2020 strict で検証する。型と Schema の二重管理はしない（TypeBox から `Static<>` を導出）。
- Schema は `id@version` で不変、バージョンは連番。登録時に安全性検査（サイズ・深さ・ノード数、正規表現の長さと危険構造、`$dynamicRef` 等の禁止、外部 `$ref` 禁止、全 object に `additionalProperties:false` を要求）。任意コードの検証器は持たない。
- Definition Type の Schema を上げると、既存定義は同じ ChangeSet で新バージョンへ移行しない限り評価がブロックされる（明示的移行）。
- 検証区分: structural（Ajv）／referential（型・スコープ・Schema の存在）／semantic（正本一意、存在要件、表現制約）／conformance（外部検証器の証跡）。混ぜない。
- 現行／履歴: `discover_definitions` は active のみ。履歴は `get_definition_history` で別取得。

## 4. ポリシー解決

- Policy（再利用可能なルール群）と Binding（Policy をスコープに結ぶ。`includeDescendants`）を分離。
- Policy と Binding の版と状態の遷移（定義・改訂・廃止、結び付け・結び直し・解除、期待した版による楽観的排他、廃止した Policy の ID は再定義しない）は `models/governance/policy.dt` が正本で、生成コードを `governance/domain/lifecycle.ts` 経由で使う。ルールの内容の解釈（解決・緩和）は domain の TypeScript で行う。Binding を外すと記録は残さず（履歴は監査ログ）、同じ ID は新規として結び直す。
- Scope は外部プロバイダ参照 `provider:namespace:externalId`。`gov:*` は Governance 自身、`dt:context:*` / `dt:aggregate:*` は DT モデルから都度導出（複製しない）。
- **DT 要素の改名・移動の検出**: Governance は変更前後のモデルを自分で読み、消えた要素と現れた要素のうち、自身の名前（とコンテキスト名）を伏せた「形」が一致し、かつ双方で一意に対応するものを、コンテキストの改名・集約の改名・集約のコンテキスト間移動として報告する（`modelChanges`）。曖昧なもの、名前以外も変わったものは削除＋新規のまま。検出した変更は `successor` を持ち、旧スコープと後継スコープ両方の実効ポリシーの join が適用される。Binding・定義の付け替えは自動では行わず、旧スコープに残る Binding・定義のブロッカーに、追加すべき `scope.migrate` 項目を示す（付け替え自体は Policy 変更として人間の管理者承認が必要）。
- 解決は束の join（`governance/domain/effect-lattice.ts`）: deny は any、承認は和（human-only が包含）、check は和、representation は積、canonical は一意でなければ conflict、required+optional=required、required+prohibited=conflict、persistent が transient に勝つ。可換・結合・冪等・単調を fast-check の PBT で検証。後勝ちはない。
- 解決不能（未知スコープ、親欠落、循環、未知・廃止 Policy への Binding、適用 Policy なし）はすべて conflict = fail closed。
- 実効ポリシーは保存しない（常に現行正本から計算）。

## 5. ChangeSet

DomainTrail モデル `models/change-management/change-set.dt` が正本。状態:
Draft → Evaluated → Authorized → (Publishing → Committed | PublicationIncomplete | Integrating → Committed | RecoveryRequired) / Committed（内部のみ）、および Stale・Rejected・Cancelled。

- 仕様書の Reviewing は Evaluated に統合した（Evaluated の間に承認・証跡を集める）。
- **評価**: 信頼された差分（Governance 自身のストア、または Git から自分で取った差分 + `dt show`）から AssessedChange を作り、変更ごとに before/after の実効ポリシーの join を適用する。policy と実装を同じ ChangeSet で変えても旧制約は残る。
- **fingerprint** = sha256(canonical JSON of 内容, 外部 base/candidate, governance revision, Schema バージョン, 評価結果, 義務, ブロッカー, 反映先)。承認・証跡はこれに束縛され、再評価・改訂で引き継がない。
- **認可**時に完全に再評価し、fingerprint か governance revision が変わっていれば Stale。
- **Governance revision** は、Governance の記録（Policy・Binding・gov スコープ・定義型・Schema・定義）が実際に変わる確定のときだけ上がる。外部コードだけを反映する ChangeSet の確定では上がらない（確定と履歴は記録する）。以前は確定のたびに上げていたため、同時に認可した無関係な ChangeSet が、2 件目以降すべて回復待ちになっていた。記録が同じなら評価の前提も同じなので、上げないことで緩む不変条件はない。
- **反映**: Governance がリポジトリ自身から反映を証明する（`infrastructure/src/git/discovery.ts` の `observe`）。監視 ref の base 以降の first-parent 履歴に、次のいずれかがあれば証明済み:
  - `exact`: candidate そのもの（fast-forward。上に後続コミットがあってもよい）
  - `merge`: candidate を取り込んだマージコミットで、その tree が `git merge-tree` によるクリーンなマージ結果と一致する（マージで未レビューの編集を混ぜていない）
  - `tree`: tree が candidate と一致するコミット（base が動いていない状態での squash・rebase）
  証明できない場合（main が動いた後の squash、編集入りのマージ等）は Committed にしない。全対象が証明されたら Committed、一部だけ動いた場合は PublicationIncomplete。Governance 状態が評価後に変わっていれば RecoveryRequired。
- **統合検証**（Integrating）: `merge` で証明した反映のうち、マージコミットの tree が candidate の tree と異なるもの（base が動いた後のマージ）は、観測に `combined`（そのマージコミット）を付ける。マージ結果は誰も評価・検証していないため、全反映先が証明されても確定せず Integrating に移り、評価の検証義務（VerificationNeeded）をマージ結果でも満たすまで待つ（モデルの `integrated`、`confirmPublication` の `noUnverifiedIntegration`）。
  - 統合検証証跡（`recordIntegrationEvidence`、HTTP `POST /api/change-sets/:id/integration-evidence`、MCP `submit_integration_evidence`）は、その検証項目に割り当てられた verifier だけが、観測した `combined` revision に対してだけ記録できる（それ以外は NotCombinedRevision）。同じ revision・検証項目は最新の 1 件だけを数える。
  - 全統合 revision で全検証義務が合格したら、`observe_publication` が確定する（`confirmIntegration`。Governance revision が評価時と違えば RecoveryRequired）。承認はやり直さない。承認は差分（内容）に対する判断で、マージで内容は変えていない（クリーンなマージであることは証明済み）ため。
  - 失敗している間は確定しない。main はすでに動いているので、main を直す変更を新しい ChangeSet で出すか、人間の管理者が RecoveryRequired に移して回復・放棄する。
  - base が動いていないマージ（tree が candidate と同じ）、fast-forward、`tree` 証明は、検証済みの内容そのものなので統合検証は不要。
  - 以前は `merge` 証明でそのまま確定していたため、同じ base から分かれた 2 つの ChangeSet を順にマージすると、組み合わせた結果を誰も検証しないまま Committed になっていた（片方がスコープを消し、もう片方がそこにコードを足す等の意味の衝突を見逃す）。
- 証明できない反映は、人間の管理者が RecoveryRequired に移し、証明できる状態に整えて回復（Committed）するか、放棄（Cancelled。何も確定しない。main 上の実際の内容は新しい ChangeSet で統治し直す）する。分散トランザクションは使わない。内部のみの変更は SQLite の 1 トランザクション（OCC: ChangeSet version と workspace revision）で現在状態と履歴を書く。
- 改訂（revise）は Draft / Evaluated / Stale から Draft に戻し、評価・承認・証跡を捨てる。
- **証跡は検証項目ごとに最新の 1 件だけを数える**（`recordEvidence` が同じ検証項目の古い証跡を置き換える）。CI の再実行はできる。後から失敗すれば未充足に戻り、再実行で成功すれば充足する。以前は成功が 1 件あれば充足としていたため、不安定なテストを成功するまで再実行して通せ、承認後に出た失敗も無視されていた。過去の実行（成否）は履歴に残る。
- **承認の取り消し**（`withdrawApproval`、MCP `withdraw_approval`）: 承認者は Evaluated の間だけ自分の承認（全ロール分）を取り消せる。他者の承認は取り消せない（取り消す承認がなければ NoApproval）。取り消した承認は義務の充足に数えない。認可後は取り消せない。認可は全義務の充足を確かめた時点の判断で、取り消しで遡って無効にすると確定済みの内容と矛盾するため。承認を撤回したい理由が認可後に見つかった場合は、新しい ChangeSet で戻す。

## 6. 義務と変更権限

- Policy の `changeAuthority`: autonomous / ai_review / human_approval / prohibited。
- コード内の不変の下限（Policy では下げられない。`change-management/domain/obligations.ts`）:
  - Policy・Binding・Scope・Definition Type・Schema の変更 → 人間の administrator 承認
  - 実効ポリシーの緩和を検出 → 人間の administrator 承認
  - ai_review で承認指定なし → reviewer 承認、human_approval で人間指定なし → 人間の domain_owner 承認
  - impact unknown かつ autonomous → reviewer 承認
- **ファイル変更の影響の分類（impact rules）**: Git から取り出したファイル変更の impact は、管理者がリポジトリ登録時に設定する規則（管理 CLI `repo-add --impact 'glob[:op,op]=impact'`）で決める。パスと操作の最初に一致した規則を使い、どれにも一致しなければ unknown。モデルファイルはモデルとして評価するので対象外。
  - 規則はリポジトリの中身ではなく Governance の DB にあり、帯域外の管理 CLI でだけ設定する。AI は自分の変更の分類を変えられない。
  - 以前はファイル変更の impact を常に unknown にしていた。上の下限（unknown かつ autonomous → reviewer 承認）と組み合わさり、Policy で autonomous にしてもファイル変更は必ずレビュー承認が要り、自律で入る変更が構造的に存在しなかった（ドッグフーディングで自律の変更が 0 件だった原因）。下限そのもの（判断できないものは通さない）は変えず、管理者が判断した分だけ unknown を減らす。
  - 既存テストの変更・削除は検証を弱められるので、規則は操作ごとに書ける（例: `tests/**:create=compatible` は追加だけを compatible にし、変更・削除は unknown のまま）。
- **緩和検出**は、変更前に存在したスコープ × 全対象種別 × 代表的な操作・影響 × 定義タイプの同値類を網羅し、before/after の実効ポリシーを比較する（`impact-analysis.ts`）。仕様が許す「全 Policy 変更に管理者承認」という保守的規則に加え、実際の意味的比較をしている。新規スコープは比較対象外（変更前に制約がないため）。
- 承認者は提案者と別でなければならない（モデルの `notProposer`）。human-only 承認は kind=human の主体のみ。

## 7. 主体と信頼境界

- 主体・ロールは認証（Bearer トークン、SHA-256 ハッシュで保存）からのみ決まる。MCP ツールに identity・role の入力はない（approve の `role` は「自分のどのロールで承認するか」で、サーバ側で保有を検査）。
- ロール: administrator / domain_owner / reviewer / agent / verifier。administrator は人間のみ。
- **最上位の信頼境界は帯域外**: 初期化、主体・トークン、リポジトリ登録は管理 CLI（DB 直接）だけで行い、API・MCP からは操作できない。
- 証跡を記録できるのは、その検証項目に割り当てられた verifier ロールの主体（管理 CLI の `verifier-assign` で帯域外に設定）と、Governance 内蔵の検証器（`dt-check`。固定バージョンの dt を Governance 側で実行し、対象リポジトリのスクリプトは実行しない）だけ。割り当てのない検証項目の証跡は誰からも受け付けない（fail closed）。内蔵の検証項目には外部主体を割り当てられない。
- SQLite DB は AI の作業ツリーの外に置く（`GOVERNANCE_DB`）。

## 8. 標準ポリシー

`governance/domain/standard-policies.ts`: baseline、policy-protection（初期化時に有効）、domain-integrity、monetary-integrity、privacy、external-integration、architecture。追加の有効化は ChangeSet（policy.put + binding.put）で、policy-protection により人間の管理者承認が必要。

## 9. 検証の状況（事実のみ）

| 対象 | 方法 | 状態 |
|---|---|---|
| ChangeSet・Policy・Binding の状態機械と事前条件 | `dt check`（静的）＋ DT 生成コントラクトテスト＋モデルベーステスト（fast-check、seed 固定） | 実行・通過 |
| 解決の束の性質（可換・結合・冪等・単調、緩和の健全性） | fast-check PBT | 実行・通過。証明ではない |
| ユースケース（自己承認拒否、承認の取り消し、fingerprint 束縛、Stale、緩和検出、fail closed、スコープ移行、部分反映、統合検証、回復権限ほか） | vitest（インメモリ） | 実行・通過 |
| SQLite・Ajv・Git・dt の実アダプタ | 統合テスト | 実行・通過 |
| HTTP＋MCP＋管理 CLI のエンドツーエンド、Governance 自身のリポジトリでのドッグフーディング | `tests/e2e` | 実行・通過 |
| 運用シナリオ（ビルド済みのバックエンド・stdio の MCP サーバ・管理 CLI を実プロセスで起動し、提案〜反映、不正の拒否、Stale、ポリシー有効化と緩和、マージコミットでの反映の証明と、main が動いた後の squash を証明できず回復・放棄に回すこと、回復・放棄、マージ結果での統合検証、改名検出の 55 項目） | `tests/e2e/scenario.test.ts` | 実行・通過 |
| 依存規則 | dependency-cruiser（違反検出をプローブで確認済み） | CI で実行 |
| テストコードの型 | `npm run build` が `tsconfig.test.json`（全テスト・`tests/`・`vitest.config.ts`、出力なし）も型検査する | CI で実行 |
| TLA+ 等による網羅的モデル検査 | `dt verify` は DomainTrail 0.17.1 で「TLA+ rule verification is not available yet」 | **未検証** |

## 10. 既知の制約・未実装

- DT のコンテキストレベル要素（event・id 型など）の改名・移動は検出しない（削除＋新規）。コンテキストごと改名した場合は除く。
- 改名と同時に中身も変えた要素は改名として検出しない（削除＋新規）。
- `dt:*` スコープの移行は Binding の付け替えのみ。split は Binding を複製する。
- ChangeSet のコメントは未実装。
- 管理者が 1 人だけだと、その人が提案した Policy 変更は自己承認できない（設計どおり）。2 人目の人間の管理者を管理 CLI で追加する。
- 承認・反映の観測はポーリング（`observe_publication`）。Webhook はない。
- main が動いた後の squash マージは内容の同一性を機械的に証明できないため、人間の管理者の回復か放棄が必要。
- 同じ base から分かれた ChangeSet を `merge` で順に反映した場合、マージ結果では検証義務（CI）だけを再実行する。評価（影響分析・実効ポリシー・ブロッカー）はやり直さないので、マージ結果で初めて生じる Policy 上の問題（片方が消したスコープにもう片方がコードを足す等）は、CI が失敗しない限り検出しない。
- `node:sqlite` は Node 22 で実験的機能。
