# Governance でこのリポジトリ自身を統治する

Governance の開発そのものを Governance の ChangeSet で行うための手順。

## 役割と信頼境界

| 主体 | 種別 | 役割 | トークンを持つべき者 |
|---|---|---|---|
| 管理者（あなた） | human | administrator, domain_owner, reviewer | 人間のみ。Policy・Binding・Scope の変更と回復・放棄の承認 |
| `dev-agent` | agent | agent | 開発するエージェント。提案・評価・認可・反映の観測 |
| `review-agent` | agent | reviewer | 開発エージェントとは別のエージェント（独立レビュー） |
| `ci` | service | verifier（build / unit-tests / dependency-rules に割当） | `scripts/dogfood/verify.mjs` を実行する CI だけ |

トークンと DB は `GOVERNANCE_HOME`（既定 `~/.governance`）に置き、リポジトリには入れない。1 つのセッションが複数のトークンを持つと、提案者と別の主体のはずのレビュー・検証が、同じ者の自己申告になってしまう。Governance はトークンの主体を信じるので、この分離は運用で守る。

## 初回のみ（帯域外）

```bash
npm ci
```

```bash
npm run build
```

```bash
node scripts/dogfood/setup.mjs --admin <your-id>
```

監視する ref は、実行時のブランチ（`--ref refs/heads/<branch>` で変更可）。

## 起動

```bash
GOVERNANCE_DB=~/.governance/governance-dev.db npm run start:backend
```

開発エージェント（Claude Code など）は、リポジトリの `.mcp.json` で MCP サーバ `governance` を読み込む。トークンは環境変数で渡す:

```bash
export GOVERNANCE_TOKEN=$(cat ~/.governance/dev-agent.token)
```

MCP を読み込めない環境では `scripts/dogfood/mcp-call.mjs <tool> '<json>'` で同じツールを呼べる。

## 1 つの変更の流れ

1. 監視ブランチの先頭から作業ブランチを切り、変更をコミットする（`base` = 監視ブランチの先頭、`candidate` = 作業ブランチの先頭）。
2. `dev-agent`: `get_effective_policy` → `propose_change`（`external: [{repository: "governance", base, candidate}]`）→ `evaluate_changes` → `check_completion`。
3. `ci`: `GOVERNANCE_TOKEN=$(cat ~/.governance/ci.token) node scripts/dogfood/verify.mjs <cs-id>`。候補コミットのクリーンなチェックアウトで build・依存規則・テストを実行して証跡を記録する。`dt-check` は Governance 内蔵の検証器が評価時に実行済み。
4. `review-agent`（別のエージェント）: 差分を読み、`approve_change` か `reject_change`。認可前なら `withdraw_approval` で自分の承認を取り消せる。
5. 人間の承認が必要な義務（Policy 変更、モデルの不変条件の変更など）は管理 UI から管理者が承認する。
6. `dev-agent`: `authorize_change` → `start_publication` → 監視ブランチを candidate まで進める（fast-forward、マージコミット、squash いずれも可）→ `observe_publication` で Committed。
   - 監視ブランチが base から動いた後にマージコミットで反映した場合は Integrating になる（マージ結果は未検証のため）。`ci` が同じコマンド `node scripts/dogfood/verify.mjs <cs-id>` でマージ結果を検証して統合検証証跡を記録し、そのあと `dev-agent` がもう一度 `observe_publication` すると Committed。
7. 監視ブランチを GitHub に push する。

Governance を通さずに監視ブランチを進めた変更は、どの ChangeSet にも属さない。次の ChangeSet の base が合わなくなるため、そこで気付ける。
