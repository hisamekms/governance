# AGENTS.md

Governance の開発に参加するエージェント・開発者向けの短い指示。詳細な設計は docs/design.md。

## コマンド

- `npm ci` — 依存の導入
- `npm run verify` — ビルド・依存規則・`dt check`・生成コード鮮度・全テスト（コミット前に通すこと）
- `npm run dt:generate` — `models/` を変えたら実行し、生成物もコミット
- `npx vitest run <path>` — 個別テスト

## 守ること

- `models/` の DomainTrail モデルが ChangeSet の状態遷移の正本。状態・事前条件を変えるときはモデルを先に変え、`packages/core/src/generated/` は手で編集しない。DT の構文は推測せず `dt check` / `dt guide` で確かめる。
- 層: domain は純粋（application・infrastructure・Node API・他 BC の domain に依存しない）。他 BC は `index.ts` 経由のみ。MCP は HTTP API のクライアントに留め、ユースケースを二重実装しない。`npm run lint:deps` が検査する。
- 公開契約は `packages/contracts`（TypeBox）だけで定義し、型と JSON Schema を二重管理しない。`additionalProperties: false` を保つ。
- 失敗は閉じる側に倒す: 評価できない変更・解決できないポリシーはブロッカーにする。
- 主体・ロール・検証結果・完了を入力から信用しない。認証済み主体と信頼された検証器だけが根拠。
- 統治の不変条件（自己承認禁止、fingerprint 束縛、Stale、緩和検出、部分反映を Committed にしない等）を変えるときは、テストを先に変え、理由を docs/design.md に書く。最上位の信頼境界（管理 CLI、初期管理者）を API/MCP に出さない。
- 秘密情報（トークン、DB）をコミットしない。
- docs/design.md には現行の設計と、実際に検証したことだけを書く。未検証のことは未検証と書く。

## このリポジトリ自身の変更を Governance で統治する場合

docs/dogfooding.md の流れに従う。開発エージェントは `dev-agent` のトークンだけを使い、レビュー（`review-agent`）・検証（`ci`）・人間の承認を自分で行わない。`check_completion` の `unmet` と `next` が次にすべきことを示す。
