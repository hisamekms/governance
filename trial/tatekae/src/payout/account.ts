// 振込先口座（models/payout.dt の BankAccount）。口座情報は個人情報: 画面やログには伏せて出す。
export interface BankAccount {
  readonly owner: string;
  readonly bank: string;
  readonly branch: string;
  readonly accountNumber: string;
  readonly holder: string;
}

export function register(owner: string, bank: string, branch: string, accountNumber: string, holder: string): BankAccount {
  if (!/^[0-9]{4}$/.test(bank)) throw new Error('銀行コードは 4 桁');
  if (!/^[0-9]{3}$/.test(branch)) throw new Error('支店コードは 3 桁');
  if (!/^[0-9]{7}$/.test(accountNumber)) throw new Error('口座番号は 7 桁');
  if (!holder) throw new Error('名義は空でない');
  return { owner, bank, branch, accountNumber, holder };
}

/** 表示用。口座番号は下 3 桁だけを出す。 */
export function masked(a: BankAccount): string {
  return `${a.bank}-${a.branch} ****${a.accountNumber.slice(-3)}`;
}
