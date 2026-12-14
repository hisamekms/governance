# Tatekae（架空の経費精算サービス）

Governance の価値検証のための架空のプロダクト。社員が立て替えた経費を申請し、上長が承認し、精算額を振り込む。

- `models/` — DomainTrail のモデル（申請・承認の流れ、金額、振込先口座）
- `src/claim` — 申請と承認
- `src/settlement` — 精算額の計算（金額）
- `src/payout` — 振込先口座（個人情報）
- `src/ui` — 画面の文言

```bash
npm ci && npm run build && npm test && npx dt check
```
