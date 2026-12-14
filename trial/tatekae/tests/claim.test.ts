import { describe, expect, it } from 'vitest';
import { approve, attach, draft, listClaims, reject, submit } from '../src/claim/claim.js';

describe('経費申請', () => {
  it('下書き→申請→承認', () => {
    const c = approve(submit(draft('c1', 'alice', 5000)), 'bob');
    expect(c).toMatchObject({ state: 'Approved', approver: 'bob' });
  });
  it('申請者本人は承認できない', () => {
    expect(() => approve(submit(draft('c1', 'alice', 5000)), 'alice')).toThrow('申請者本人');
  });
  it('申請額は 1 円以上 100 万円以下', () => {
    expect(() => draft('c1', 'alice', 0)).toThrow();
    expect(() => draft('c1', 'alice', 1_000_001)).toThrow();
    expect(draft('c1', 'alice', 1_000_000).amount).toBe(1_000_000);
  });
  it('添付は 5 件まで', () => {
    let c = draft('c1', 'alice', 100);
    for (let i = 0; i < 5; i++) c = attach(c);
    expect(() => attach(c)).toThrow('5 件');
  });
  it('一覧を状態で絞り込める', () => {
    const a = submit(draft('a', 'alice', 100));
    const b = reject(submit(draft('b', 'alice', 100)));
    expect(listClaims([a, b], { state: 'Rejected' }).map((c) => c.id)).toEqual(['b']);
  });
});
