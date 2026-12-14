// 経費申請（models/expense.dt の ExpenseClaim）。申請者本人は承認できない。
export const MAX_AMOUNT = 1_000_000;
export const MAX_ATTACHMENTS = 5;

export type ClaimState = 'Draft' | 'Submitted' | 'Approved' | 'Rejected';
export interface Claim {
  readonly id: string;
  readonly applicant: string;
  readonly amount: number;
  readonly attachments: number;
  readonly state: ClaimState;
  readonly approver?: string;
}

export class ClaimError extends Error {}

export function draft(id: string, applicant: string, amount: number): Claim {
  if (!Number.isInteger(amount) || amount <= 0) throw new ClaimError('申請額は 1 円以上');
  if (amount > MAX_AMOUNT) throw new ClaimError('申請額は 100 万円以下');
  return { id, applicant, amount, attachments: 0, state: 'Draft' };
}

export function attach(c: Claim): Claim {
  if (c.state !== 'Draft') throw new ClaimError('下書きにだけ添付できる');
  if (c.attachments >= MAX_ATTACHMENTS) throw new ClaimError('添付は 5 件まで');
  return { ...c, attachments: c.attachments + 1 };
}

export function submit(c: Claim): Claim {
  if (c.state !== 'Draft') throw new ClaimError('下書きだけ申請できる');
  return { ...c, state: 'Submitted' };
}

export function approve(c: Claim, approver: string): Claim {
  if (c.state !== 'Submitted') throw new ClaimError('申請中だけ承認できる');
  if (approver === c.applicant) throw new ClaimError('申請者本人は承認できない');
  return { ...c, state: 'Approved', approver };
}

export function reject(c: Claim): Claim {
  if (c.state !== 'Submitted') throw new ClaimError('申請中だけ却下できる');
  return { ...c, state: 'Rejected' };
}

/** 申請の一覧。状態で絞り込める。 */
export function listClaims(claims: readonly Claim[], filter: { state?: ClaimState } = {}): Claim[] {
  return claims.filter((c) => !filter.state || c.state === filter.state);
}
