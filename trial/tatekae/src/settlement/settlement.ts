// 精算額の計算（models/expense.dt の Settlement）。金額に関わるので、変更には人間の承認が要る。
export interface Settlement {
  readonly id: string;
  readonly claim: string;
  readonly amount: number;
  readonly state: 'Calculated' | 'Paid';
}

/** 承認額から精算額を計算する。社内規程により、1 円未満の端数は切り捨てる。 */
export function settlementAmount(approvedAmount: number, rate = 1): number {
  const amount = Math.floor(approvedAmount * rate);
  if (amount < 0) throw new Error('精算額は 0 円以上');
  return amount;
}

export function calculate(id: string, claim: string, approvedAmount: number, rate = 1): Settlement {
  return { id, claim, amount: settlementAmount(approvedAmount, rate), state: 'Calculated' };
}

export function markPaid(s: Settlement): Settlement {
  if (s.state !== 'Calculated') throw new Error('計算済みだけ支払済みにできる');
  return { ...s, state: 'Paid' };
}
