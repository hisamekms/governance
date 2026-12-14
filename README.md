# Governance

AI エージェントが自律的に変更を行うための Definition Governance 基盤（MVP）。
何を定義するか・どの形式で・どこを正本とし・誰がどの条件で変更でき・何をもって完了とするかを、明示的なポリシーと信頼された検証で統治する。業務モデルは [DomainTrail](https://github.com/hisamekms/domaintrail) が正本。

設計: [docs/design.md](docs/design.md) ／ 開発者・エージェント向け: [AGENTS.md](AGENTS.md)

## 必要環境

Node.js 22.13 以上（`node:sqlite` を使用）、git。

```bash
npm ci
```

```bash
npm run verify
```

`verify` はビルド、依存規則検査、`dt check`、生成コードの鮮度確認、全テストを実行する。

## 起動

DB は AI の作業ツリーの外に置くこと。

```bash
npm run build
```

```bash
npm run admin -- init --admin alice --db /srv/governance/gov.db
```

（初期管理者のトークンが一度だけ表示される）

```bash
npm run admin -- principal-add --id agent-a --kind agent --roles agent --db /srv/governance/gov.db
```

```bash
npm run admin -- token --id agent-a --db /srv/governance/gov.db
```

```bash
npm run admin -- repo-add --id app --path /srv/repos/app --model-root . --rule 'src/billing/**=dt:context:Billing' --impact 'docs/**=editorial' --impact 'tests/**:create=compatible' --db /srv/governance/gov.db
```

```bash
GOVERNANCE_DB=/srv/governance/gov.db npm run start:backend
```

管理 UI は http://127.0.0.1:4600/ （トークンでサインイン）。

## エージェントからの利用（MCP, stdio）

```json
{
  "mcpServers": {
    "governance": {
      "command": "node",
      "args": ["/path/to/governance/apps/mcp/dist/main.js"],
      "env": { "GOVERNANCE_URL": "http://127.0.0.1:4600", "GOVERNANCE_TOKEN": "gov_..." }
    }
  }
}
```

主なツール: `list_definition_types` `get_definition_schema` `get_effective_policy` `discover_definitions` `propose_change` `evaluate_changes` `check_completion` `submit_evidence`（verifier のみ）`approve_change`（提案者以外）`authorize_change` `start_publication` `observe_publication`。
主体はトークンで決まり、ツール引数で名乗ることはできない。

典型的な流れ: 実効ポリシーを読む → 候補コミットを作る → `propose_change`（`external: [{repository, base, candidate}]`）→ `evaluate_changes` → `check_completion` で不足（承認・証跡）を確認 → 独立レビュー・CI の証跡 → `authorize_change` → マージ → `observe_publication` で Committed。
