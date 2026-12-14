import { describe, expect, it } from 'vitest';
import { masked, register } from '../src/payout/account.js';

describe('振込先口座', () => {
  it('口座番号は伏せて表示する', () => {
    expect(masked(register('alice', '0001', '123', '1234567', 'ヤマダ ハナコ'))).toBe('0001-123 ****567');
  });
  it('桁数を検査する', () => {
    expect(() => register('alice', '1', '123', '1234567', 'x')).toThrow();
  });
});
