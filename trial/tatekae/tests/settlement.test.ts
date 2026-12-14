import { describe, expect, it } from 'vitest';
import { calculate, markPaid, settlementAmount } from '../src/settlement/settlement.js';

describe('精算', () => {
  it('1 円未満は切り捨てる', () => {
    expect(settlementAmount(1001, 0.5)).toBe(500);
  });
  it('計算済み→支払済み', () => {
    expect(markPaid(calculate('s1', 'c1', 3000)).state).toBe('Paid');
  });
});
