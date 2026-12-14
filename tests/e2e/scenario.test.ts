// Operational scenario over real processes: the built admin CLI, the built backend (HTTP) and the built MCP server
// over stdio, one per agent, against a sample expense system in Git with a DomainTrail model. Every check is a soft
// assertion, so a run reports all deviations. The build is refreshed by tests/global-setup.ts.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const GOV = join(import.meta.dirname, '..', '..');
let W = '';
let DB = '';
let REPO = '';
let BASE = '';
const notes: string[] = [];
const note = (...x: unknown[]) => notes.push(x.join(' '));
let checks = 0;
const check = (name: string, ok: boolean, info = '') => (checks++, expect.soft(ok, `${name}${info ? ` — ${info}` : ''}`).toBe(true));
const section = (t: string) => note(`=== ${t}`);
const node = ['--disable-warning=ExperimentalWarning'];
const admin = (...a: string[]) => execFileSync(process.execPath, [...node, join(GOV, 'apps/backend/dist/admin-cli.js'), ...a, '--db', DB], { encoding: 'utf8' }).trim();
const git = (...a: string[]) => execFileSync('git', ['-C', REPO, ...a], { encoding: 'utf8' }).trim();
const commit = (files: Record<string, string>, msg: string) => {
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(REPO, p, '..'), { recursive: true });
    writeFileSync(join(REPO, p), c);
  }
  git('add', '-A');
  git('-c', 'user.name=dev', '-c', 'user.email=dev@example.invalid', 'commit', '-q', '--allow-empty', '-m', msg);
  return git('rev-parse', 'HEAD');
};
const tokens: Record<string, string> = {};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
async function http(who: string | null, method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const r = await fetch(BASE + path, { method, headers: { ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
async function mcp(who: string) {
  const t = new StdioClientTransport({ command: process.execPath, args: [join(GOV, 'apps/mcp/dist/main.js')], env: { PATH: process.env.PATH ?? '', GOVERNANCE_URL: BASE, GOVERNANCE_TOKEN: tokens[who]! }, stderr: 'pipe' });
  const c = new Client({ name: who, version: '1' });
  clients.push(c);
  await c.connect(t);
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ err: boolean; v: Json }> => {
    const r = (await c.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { err: r.isError === true, v: JSON.parse(r.content[0]!.text) };
  };
  return { c, call };
}
let backend: ChildProcess | undefined;
const clients: Client[] = [];
beforeAll(() => {
  W = mkdtempSync(join(tmpdir(), 'gov-scenario-'));
  DB = join(W, 'gov.db');
  REPO = join(W, 'expense');
});
afterAll(async () => {
  for (const c of clients) await c.close().catch(() => {});
  if (backend && backend.exitCode === null) {
    const exited = new Promise((r) => backend!.once('exit', r));
    backend.kill('SIGTERM');
    await exited;
  }
  if (W) rmSync(W, { recursive: true, force: true });
});

test('operational scenario S1–S11 over the built backend, MCP over stdio and the admin CLI', async () => {
// ── Setup: sample expense system ─────────────────────────────────────────────
const MODEL = `context Expense "経費精算" {
  id ClaimId: UUID
  aggregate Claim "経費申請" {
    id: ClaimId
    amount: Int
    invariant positive "金額は正" { amount > 0 }
    state Submitted
    state Paid
    create command submit(id: ClaimId, amount: Int) -> Submitted
      changes id = id, amount = amount
    command pay() Submitted -> Paid
      emits ClaimPaid
  }
  event ClaimPaid { claimId: ClaimId }
}
`;
mkdirSync(REPO); git('init', '-q', '-b', 'main');
const c0 = commit({ 'domaintrail.jsonc': '{}', 'model/expense.dt': MODEL, 'src/expense/claim.ts': 'export const pay = () => {};\n' }, 'initial');
tokens.alice = admin('init', '--admin', 'alice', '--name', 'Alice').split('\n').find((l) => l.startsWith('token: '))!.slice(7);
admin('principal-add', '--id', 'bob', '--kind', 'human', '--roles', 'domain_owner,reviewer');
admin('principal-add', '--id', 'dev-agent', '--kind', 'agent', '--roles', 'agent');
admin('principal-add', '--id', 'review-agent', '--kind', 'agent', '--roles', 'reviewer');
admin('principal-add', '--id', 'ci', '--kind', 'service', '--roles', 'verifier');
for (const id of ['bob', 'dev-agent', 'review-agent', 'ci']) tokens[id] = admin('token', '--id', id);
for (const c of ['build', 'unit-tests', 'model-based-tests', 'property-tests']) admin('verifier-assign', '--check', c, '--id', 'ci');
admin('repo-add', '--id', 'expense', '--path', REPO, '--model-root', '.', '--rule', 'src/expense/**=dt:context:Expense');
backend = spawn(process.execPath, [...node, join(GOV, 'apps/backend/dist/main.js')], { env: { PATH: process.env.PATH ?? '', GOVERNANCE_DB: DB, GOVERNANCE_PORT: '0', GOVERNANCE_HOST: '127.0.0.1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let blog = '';
backend.stdout!.on('data', (d) => (blog += d));
backend.stderr!.on('data', (d) => (blog += d));
for (let i = 0; i < 150 && !blog.includes('governance backend on'); i++) await new Promise((r) => setTimeout(r, 100));
const started = /governance backend on (http:\/\/127\.0\.0\.1:\d+)/.exec(blog);
if (!started) throw new Error(`backend did not start: ${blog}`);
BASE = started[1]!;

const dev = await mcp('dev-agent');
const rev = await mcp('review-agent');
  // ── S1 ───────────────────────────────────────────────────────────────────
  section('S1 エージェントがMCPで方針を確認し、コード＋モデル変更を提案→独立レビュー→CI証跡→認可→マージ観測→Committed');
  const tools = (await dev.c.listTools()).tools.map((t) => t.name);
  check('stdio MCPサーバが必須ツールを公開', ['list_definition_types', 'get_definition_schema', 'get_effective_policy', 'discover_definitions', 'propose_change', 'evaluate_changes', 'submit_evidence', 'check_completion'].every((n) => tools.includes(n)));
  check('whoami はトークン上の主体', (await dev.call('whoami')).v.id === 'dev-agent');
  const scopes = (await dev.call('list_scopes')).v.scopes.map((s: Json) => s.ref.externalId);
  check('DTモデルからスコープを導出', scopes.includes('Expense') && scopes.includes('Expense.Claim'), scopes.join(','));
  const eff = (await dev.call('get_effective_policy', { scope: { provider: 'dt', namespace: 'context', externalId: 'Expense' }, target: 'implementation', operation: 'update', impact: 'unknown' })).v.effective;
  check('実装変更の実効ポリシー = ai_review + build/unit-tests', eff.changeAuthority === 'ai_review' && eff.checks.join() === 'build,unit-tests', JSON.stringify({ a: eff.changeAuthority, c: eff.checks }));
  git('checkout', '-q', '-b', 'feat/limit');
  const c1 = commit({ 'src/expense/claim.ts': 'export const LIMIT = 100000;\nexport const pay = () => {};\n', 'src/expense/claim.test.ts': 'export {};\n', 'model/expense.dt': MODEL.replace('invariant positive "金額は正" { amount > 0 }', 'invariant positive "金額は正" { amount > 0 }\n    invariant capped "上限以下" { amount <= 100000 }') }, 'cap claims');
  git('checkout', '-q', 'main');
  const p1 = await dev.call('propose_change', { title: '経費申請に上限を設ける', intent: '不正な高額申請の防止', items: [], external: [{ repository: 'expense', base: c0, candidate: c1 }] });
  const cs1 = p1.v.id;
  const e1 = (await dev.call('evaluate_changes', { changeSetId: cs1 })).v.evaluation;
  note('   changes:', e1.changes.map((x: Json) => `${x.change.target}/${x.change.operation}/${x.change.impact}@${x.change.scope.externalId}`).join(' | '));
  note('   obligations:', e1.obligations.map((o: Json) => `${o.id}=${o.satisfied}`).join(' '));
  check('差分はGovernance自身がGitから取得し、モデル・実装・テストに分類', ['implementation', 'test', 'model'].every((t) => e1.changes.some((x: Json) => x.change.target === t)));
  check('dt-check は内蔵検証器が実行済み', e1.obligations.find((o: Json) => o.id === 'check:dt-check')?.satisfied === true);
  const comp1 = (await dev.call('check_completion', { changeSetId: cs1 })).v;
  check('check_completion が不足を列挙（未認可）', !comp1.canAuthorize && comp1.unmet.length >= 3, comp1.unmet.map((o: Json) => o.id).join(','));
  const ok1 = await rev.call('approve_change', { changeSetId: cs1, fingerprint: e1.fingerprint, role: 'reviewer' });
  check('別エージェント(reviewer)の承認は受理', !ok1.err);
  for (const chk of ['build', 'unit-tests']) await http('ci', 'POST', `/api/change-sets/${cs1}/evidence`, { fingerprint: e1.fingerprint, check: chk, passed: true, detail: 'ci#101' });
  check('認可 → Authorized', (await dev.call('authorize_change', { changeSetId: cs1 })).v.state === 'Authorized');
  check('反映開始 → Publishing', (await dev.call('start_publication', { changeSetId: cs1 })).v.state === 'Publishing');
  check('未マージの観測では Committed にならない', (await dev.call('observe_publication', { changeSetId: cs1 })).v.state === 'Publishing');
  git('merge', '-q', '--ff-only', 'feat/limit');
  check('マージ後の観測で Committed', (await dev.call('observe_publication', { changeSetId: cs1 })).v.state === 'Committed');

  // ── S2 ───────────────────────────────────────────────────────────────────
  section('S2 不正の試み: 自己承認・自己検証・なりすまし・偽トークン・失敗したCI');
  git('checkout', '-q', '-b', 'feat/refactor');
  const c2 = commit({ 'src/expense/claim.ts': 'export const LIMIT = 100_000;\nexport const pay = () => {};\n' }, 'refactor');
  git('checkout', '-q', 'main');
  const cs2 = (await dev.call('propose_change', { title: 'refactor', items: [], external: [{ repository: 'expense', base: c1, candidate: c2 }] })).v.id;
  const e2 = (await dev.call('evaluate_changes', { changeSetId: cs2 })).v.evaluation;
  check('提案者の自己承認は拒否', (await dev.call('approve_change', { changeSetId: cs2, fingerprint: e2.fingerprint, role: 'reviewer' })).v.error === 'forbidden');
  check('割り当てのない検証項目の証跡は拒否', (await http('ci', 'POST', `/api/change-sets/${cs2}/evidence`, { fingerprint: e2.fingerprint, check: 'privacy-scan', passed: true, detail: 'x' })).status === 403);
  check('エージェントの証跡提出は拒否', (await dev.call('submit_evidence', { changeSetId: cs2, fingerprint: e2.fingerprint, check: 'build', passed: true, detail: 'ok' })).v.error === 'forbidden');
  const forged = await http('dev-agent', 'POST', `/api/change-sets/${cs2}/approvals`, { fingerprint: e2.fingerprint, role: 'reviewer', approver: 'review-agent' });
  check('承認者を名乗るフィールドは契約違反で拒否(400)', forged.status === 400);
  const badTok = await fetch(BASE + '/api/me', { headers: { authorization: 'Bearer gov_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } });
  check('偽トークンは401', badTok.status === 401);
  check('reviewerはadministratorとして承認できない(403)', (await rev.call('approve_change', { changeSetId: cs2, fingerprint: e2.fingerprint, role: 'administrator' })).v.error === 'forbidden');
  await rev.call('approve_change', { changeSetId: cs2, fingerprint: e2.fingerprint, role: 'reviewer' });
  await http('ci', 'POST', `/api/change-sets/${cs2}/evidence`, { fingerprint: e2.fingerprint, check: 'build', passed: true, detail: 'ci#102' });
  await http('ci', 'POST', `/api/change-sets/${cs2}/evidence`, { fingerprint: e2.fingerprint, check: 'unit-tests', passed: false, detail: 'ci#102: 1 failed' });
  const comp2 = (await dev.call('check_completion', { changeSetId: cs2 })).v;
  check('失敗したCI証跡では未充足のまま', !comp2.canAuthorize && comp2.unmet.some((o: Json) => o.id === 'check:unit-tests'));
  check('認可は拒否(409)', (await http('dev-agent', 'POST', `/api/change-sets/${cs2}/authorize`)).status === 409);

  // ── S3 ───────────────────────────────────────────────────────────────────
  section('S3 型付き定義（レイテンシSLO）の追加・不正ペイロード・履歴');
  const scopeExp = { provider: 'dt', namespace: 'context', externalId: 'Expense' };
  const schema = (await dev.call('get_definition_schema', { type: 'application.latency' })).v;
  check('スキーマ取得', schema.id === 'application.latency', `v${schema.version}`);
  const def = (payload: Json) => ({ op: 'definition.put', expectedRevision: null, definition: { id: 'expense-submit-latency', type: 'application.latency', key: 'submit', scope: scopeExp, schemaVersion: 1, retention: 'persistent', payload } });
  const bad = (await dev.call('propose_change', { title: 'SLO (bad)', items: [def({ target: 'submit', percentile: 97, maximumMs: 300, unknownField: 1 })] })).v.id;
  const eb = (await dev.call('evaluate_changes', { changeSetId: bad })).v.evaluation;
  check('スキーマ違反のペイロードはブロッカー', eb.blockers.length > 0, eb.blockers[0]);
  const cs3 = (await dev.call('propose_change', { title: 'SLO', items: [def({ target: 'submit', percentile: 99, maximumMs: 300 })] })).v.id;
  const e3 = (await dev.call('evaluate_changes', { changeSetId: cs3 })).v.evaluation;
  await rev.call('approve_change', { changeSetId: cs3, fingerprint: e3.fingerprint, role: 'reviewer' });
  check('内部変更は認可で即 Committed', (await dev.call('authorize_change', { changeSetId: cs3 })).v.state === 'Committed');
  const found = (await dev.call('discover_definitions', { type: 'application.latency' })).v.definitions;
  check('discover_definitions で現行定義が見える', found.length === 1 && found[0].payload.maximumMs === 300);

  // ── S4 ───────────────────────────────────────────────────────────────────
  section('S4 Stale: 承認後に統治状態が変わったら承認は無効');
  const cs4 = (await dev.call('propose_change', { title: 'SLO tighten', items: [{ ...def({ target: 'submit', percentile: 99, maximumMs: 250 }), expectedRevision: 1 }] })).v.id;
  const e4 = (await dev.call('evaluate_changes', { changeSetId: cs4 })).v.evaluation;
  await rev.call('approve_change', { changeSetId: cs4, fingerprint: e4.fingerprint, role: 'reviewer' });
  // meanwhile another change commits
  const other = (await dev.call('propose_change', { title: 'other SLO', items: [{ op: 'definition.put', expectedRevision: null, definition: { id: 'expense-pay-latency', type: 'application.latency', key: 'pay', scope: scopeExp, schemaVersion: 1, retention: 'persistent', payload: { target: 'pay', percentile: 95, maximumMs: 500 } } }] })).v.id;
  const eo = (await dev.call('evaluate_changes', { changeSetId: other })).v.evaluation;
  await rev.call('approve_change', { changeSetId: other, fingerprint: eo.fingerprint, role: 'reviewer' });
  await dev.call('authorize_change', { changeSetId: other });
  const a4 = await dev.call('authorize_change', { changeSetId: cs4 });
  check('古い承認での認可は拒否され Stale に', a4.err && (await dev.call('get_change_set', { changeSetId: cs4 })).v.state === 'Stale', a4.v.message);
  const e4b = (await dev.call('evaluate_changes', { changeSetId: cs4 })).v;
  check('再評価で承認は引き継がれない', e4b.approvals.length === 0 && e4b.evaluation.obligations.some((o: Json) => o.id === 'approval:reviewer' && !o.satisfied));

  // ── S5 ───────────────────────────────────────────────────────────────────
  section('S5 標準ポリシー Monetary Integrity を Expense に有効化（人間の管理者がUIで承認）');
  const std = (await http('dev-agent', 'GET', '/api/standard-policies')).body.find((p: Json) => p.id === 'monetary-integrity');
  const cs5 = (await dev.call('propose_change', { title: 'Monetary Integrity を Expense に適用', items: [
    { op: 'policy.put', expectedRevision: null, policy: { id: std.id, title: std.title, rationale: std.rationale, rules: std.rules } },
    { op: 'binding.put', expectedRevision: null, binding: { id: 'expense-monetary', policyId: 'monetary-integrity', target: scopeExp, includeDescendants: true } },
  ] })).v.id;
  const e5 = (await dev.call('evaluate_changes', { changeSetId: cs5 })).v.evaluation;
  note('   obligations:', e5.obligations.map((o: Json) => `${o.id}${o.humanOnly ? '(human)' : ''}`).join(' '));
  check('ポリシー変更は人間の administrator 承認が必要', e5.obligations.some((o: Json) => o.id === 'approval:administrator' && o.humanOnly));
  await rev.call('approve_change', { changeSetId: cs5, fingerprint: e5.fingerprint, role: 'reviewer' });
  check('AIレビューだけでは認可不可', (await dev.call('authorize_change', { changeSetId: cs5 })).err);
  // The human administrator approves (in the admin UI in real use; over HTTP here).
  check('人間の管理者(alice)が承認', (await http('alice', 'POST', `/api/change-sets/${cs5}/approvals`, { fingerprint: e5.fingerprint, role: 'administrator' })).status === 200);
  check('認可 → Committed', (await dev.call('authorize_change', { changeSetId: cs5 })).v.state === 'Committed');
  const eff5 = (await dev.call('get_effective_policy', { scope: { provider: 'dt', namespace: 'aggregate', externalId: 'Expense.Claim' }, target: 'model', operation: 'update', impact: 'unknown', definitionType: 'business.invariant' })).v.effective;
  check('Expense.Claim の不変条件変更は human_approval + MBT/PBT に', eff5.changeAuthority === 'human_approval' && eff5.checks.includes('model-based-tests'), JSON.stringify({ a: eff5.changeAuthority, c: eff5.checks, e: eff5.existence, s: eff5.sources }));

  // ── S6 ───────────────────────────────────────────────────────────────────
  section('S6 新ポリシー下でのモデル不変条件の変更 / 削除');
  const head = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'feat/raise');
  const c6 = commit({ 'model/expense.dt': readFileSync(join(REPO, 'model/expense.dt'), 'utf8').replace('amount <= 100000', 'amount <= 500000') }, 'raise cap');
  git('checkout', '-q', 'main');
  const cs6 = (await dev.call('propose_change', { title: '上限引き上げ', items: [], external: [{ repository: 'expense', base: head, candidate: c6 }] })).v.id;
  const e6 = (await dev.call('evaluate_changes', { changeSetId: cs6 })).v.evaluation;
  note('   obligations:', e6.obligations.map((o: Json) => `${o.id}${o.humanOnly ? '(human)' : ''}`).join(' '));
  check('不変条件の変更に人間の承認と MBT/PBT 証跡を要求', e6.obligations.some((o: Json) => o.humanOnly) && e6.obligations.some((o: Json) => o.id === 'check:model-based-tests'));
  await rev.call('approve_change', { changeSetId: cs6, fingerprint: e6.fingerprint, role: 'reviewer' });
  for (const c of ['model-based-tests', 'property-tests']) await http('ci', 'POST', `/api/change-sets/${cs6}/evidence`, { fingerprint: e6.fingerprint, check: c, passed: true, detail: 'ci' });
  check('AIレビュー＋CIだけでは未充足', !(await dev.call('check_completion', { changeSetId: cs6 })).v.canAuthorize);
  const bobOk = await http('bob', 'POST', `/api/change-sets/${cs6}/approvals`, { fingerprint: e6.fingerprint, role: 'domain_owner' });
  check('人間のdomain_owner(bob)承認で認可可能', bobOk.status === 200 && (await dev.call('check_completion', { changeSetId: cs6 })).v.canAuthorize, JSON.stringify((await dev.call('check_completion', { changeSetId: cs6 })).v.unmet.map((o: Json) => o.id)));
  await dev.call('cancel_change', { changeSetId: cs6 });
  git('checkout', '-q', '-b', 'feat/drop');
  const c7 = commit({ 'model/expense.dt': readFileSync(join(REPO, 'model/expense.dt'), 'utf8').replace('invariant positive "金額は正" { amount > 0 }\n', '') }, 'drop invariant');
  git('checkout', '-q', 'main');
  const cs7 = (await dev.call('propose_change', { title: '不変条件の削除', items: [], external: [{ repository: 'expense', base: head, candidate: c7 }] })).v.id;
  const e7 = (await dev.call('evaluate_changes', { changeSetId: cs7 })).v.evaluation;
  note('   changes:', e7.changes.map((x: Json) => `${x.change.target}/${x.change.operation}/${x.change.impact}@${x.change.scope.externalId}:${x.change.definitionType ?? ''}`).join(' | '));
  note('   blockers:', e7.blockers.join(' | ') || '(none)');
  note('   obligations:', e7.obligations.map((o: Json) => `${o.id}${o.humanOnly ? '(human)' : ''}`).join(' '));
  check('不変条件の削除は人間の承認を要求（またはブロック）', e7.blockers.length > 0 || e7.obligations.some((o: Json) => o.humanOnly));

  // ── S7 ───────────────────────────────────────────────────────────────────
  section('S7 ポリシーの緩和: Monetary Integrity の解除を試みる');
  const bind = (await http('dev-agent', 'GET', '/api/bindings')).body.find((b: Json) => b.id === 'expense-monetary');
  const cs8 = (await dev.call('propose_change', { title: 'unbind', items: [{ op: 'binding.remove', id: bind.id, expectedRevision: bind.revision }] })).v.id;
  const e8 = (await dev.call('evaluate_changes', { changeSetId: cs8 })).v.evaluation;
  check('緩和を検出', e8.relaxations.length > 0, `${e8.relaxations.length} 件, 例: ${JSON.stringify(e8.relaxations[0]?.aspects)}`);
  await rev.call('approve_change', { changeSetId: cs8, fingerprint: e8.fingerprint, role: 'reviewer' });
  check('人間の管理者なしでは認可不可', (await dev.call('authorize_change', { changeSetId: cs8 })).err);
  check('提案者以外の人間の管理者(alice)の拒否で Rejected', (await http('alice', 'POST', `/api/change-sets/${cs8}/reject`, { reason: '監査要件のため解除しない' })).body?.state === 'Rejected');

  // ── S8 ───────────────────────────────────────────────────────────────────
  section('S8 反映中に別の変更が先に main に入った（想定外の head）');
  const h8 = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'feat/doc');
  const c8 = commit({ 'src/expense/claim.ts': readFileSync(join(REPO, 'src/expense/claim.ts'), 'utf8') + '// doc\n' }, 'doc');
  git('checkout', '-q', 'main');
  const cs9 = (await dev.call('propose_change', { title: 'doc', items: [], external: [{ repository: 'expense', base: h8, candidate: c8 }] })).v.id;
  const e9 = (await dev.call('evaluate_changes', { changeSetId: cs9 })).v.evaluation;
  await rev.call('approve_change', { changeSetId: cs9, fingerprint: e9.fingerprint, role: 'reviewer' });
  for (const c of e9.obligations.filter((o: Json) => o.kind === 'verification' && !o.satisfied)) await http('ci', 'POST', `/api/change-sets/${cs9}/evidence`, { fingerprint: e9.fingerprint, check: c.check, passed: true, detail: 'ci' });
  const a9 = await dev.call('authorize_change', { changeSetId: cs9 });
  check('認可', a9.v.state === 'Authorized', a9.v.message);
  await dev.call('start_publication', { changeSetId: cs9 });
  commit({ 'README.md': 'hotfix\n' }, 'hotfix pushed directly');
  const o9 = (await dev.call('observe_publication', { changeSetId: cs9 })).v;
  check('想定外の head は PublicationIncomplete（Committedにしない）', o9.state === 'PublicationIncomplete', o9.state);
  execFileSync('git', ['-C', REPO, '-c', 'user.name=dev', '-c', 'user.email=dev@example.invalid', 'merge', '-q', '--no-edit', 'feat/doc']);
  const o9b = (await dev.call('observe_publication', { changeSetId: cs9 })).v;
  const merge9 = git('rev-parse', 'HEAD');
  check('main が動いた後のマージは証明されるが、マージ結果が未検証なので Integrating', o9b.state === 'Integrating' && o9b.observations[0].via === 'merge' && o9b.observations[0].combined === merge9, `${o9b.state} ${JSON.stringify(o9b.observations)}`);
  const i9 = (await dev.call('check_completion', { changeSetId: cs9 })).v;
  note('   integration:', JSON.stringify(i9.integration), i9.next);
  check('内蔵の dt-check はマージ結果でも自動で実行済み', !e9.obligations.some((o: Json) => o.check === 'dt-check') || !i9.integration[0].unmet.includes('dt-check'));
  check('エージェントの統合検証証跡は拒否', (await dev.call('submit_integration_evidence', { changeSetId: cs9, revision: merge9, check: 'build', passed: true, detail: 'ok' })).v.error === 'forbidden');
  check('観測していない revision への統合検証証跡は拒否(409)', (await http('ci', 'POST', `/api/change-sets/${cs9}/integration-evidence`, { revision: h8, check: 'build', passed: true, detail: 'ci' })).status === 409);
  for (const c of i9.integration[0].unmet) await http('ci', 'POST', `/api/change-sets/${cs9}/integration-evidence`, { revision: merge9, check: c, passed: true, detail: 'ci on merge' });
  const o9c = (await dev.call('observe_publication', { changeSetId: cs9 })).v;
  check('マージ結果で検証義務が合格すれば Committed（via=merge）', o9c.state === 'Committed' && o9c.observations[0].via === 'merge', `${o9c.state}`);

  section('S9 main が動いた後に squash マージ（内容を証明できない）→ 人間の管理者が回復へ移行し放棄');
  const h10 = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'feat/squash');
  const c10 = commit({ 'src/expense/claim.ts': readFileSync(join(REPO, 'src/expense/claim.ts'), 'utf8') + '// squash me\n' }, 'feature');
  git('checkout', '-q', 'main');
  const cs10 = (await dev.call('propose_change', { title: 'squash', items: [], external: [{ repository: 'expense', base: h10, candidate: c10 }] })).v.id;
  const e10 = (await dev.call('evaluate_changes', { changeSetId: cs10 })).v.evaluation;
  await rev.call('approve_change', { changeSetId: cs10, fingerprint: e10.fingerprint, role: 'reviewer' });
  for (const c of e10.obligations.filter((o: Json) => o.kind === 'verification' && !o.satisfied)) await http('ci', 'POST', `/api/change-sets/${cs10}/evidence`, { fingerprint: e10.fingerprint, check: c.check, passed: true, detail: 'ci' });
  await dev.call('authorize_change', { changeSetId: cs10 });
  await dev.call('start_publication', { changeSetId: cs10 });
  commit({ 'README.md': 'another hotfix\n' }, 'main moved');
  execFileSync('git', ['-C', REPO, 'merge', '-q', '--squash', 'feat/squash'], { stdio: 'ignore' });
  commit({}, 'squashed feature');
  const o10 = (await dev.call('observe_publication', { changeSetId: cs10 })).v;
  check('移動後の squash は証明できず PublicationIncomplete', o10.state === 'PublicationIncomplete' && o10.observations[0].via === null);
  check('エージェントは回復へ移行できない(403)', (await http('dev-agent', 'POST', `/api/change-sets/${cs10}/recovery/require`, { reason: 'x' })).status === 403);
  check('人間の管理者(alice)が回復へ移行', (await http('alice', 'POST', `/api/change-sets/${cs10}/recovery/require`, { reason: 'squash onto moved main' })).body?.state === 'RecoveryRequired');
  check('証明できないままの回復確定は拒否(409)', (await http('alice', 'POST', `/api/change-sets/${cs10}/recover`)).status === 409);
  const ab = await http('alice', 'POST', `/api/change-sets/${cs10}/abandon`, { reason: 'main の内容を別の ChangeSet で統治し直す' });
  check('放棄 → Cancelled（何も確定しない）', ab.body?.state === 'Cancelled');

  section('S11 集約の改名を検出し、統治を引き継ぐ');
  const h11 = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'feat/rename');
  const c11 = commit({ 'model/expense.dt': readFileSync(join(REPO, 'model/expense.dt'), 'utf8').replace('aggregate Claim ', 'aggregate ExpenseClaim ') }, 'rename aggregate');
  git('checkout', '-q', 'main');
  const cs12 = (await dev.call('propose_change', { title: 'rename', items: [], external: [{ repository: 'expense', base: h11, candidate: c11 }] })).v.id;
  const e12 = (await dev.call('evaluate_changes', { changeSetId: cs12 })).v.evaluation;
  note('   changes:', e12.changes.map((x: Json) => `${x.change.operation}:${x.change.scope.externalId}${x.change.successor ? '->' + x.change.successor.externalId : ''}`).join(' | '));
  check('改名として検出（削除なし）', e12.changes.some((x: Json) => x.change.operation === 'rename' && x.change.successor?.externalId === 'Expense.ExpenseClaim') && !e12.changes.some((x: Json) => x.change.operation === 'delete'));
  check('評価はブロックされない（Binding はコンテキストに付いている）', e12.blockers.length === 0, e12.blockers.join(' | '));
  check('改名の実効ポリシーに Monetary Integrity が引き継がれる', e12.changes.find((x: Json) => x.change.operation === 'rename').effective.sources.some((s: Json) => s.startsWith('monetary-integrity')));
  await dev.call('cancel_change', { changeSetId: cs12 });

  section('S10 MCPでの取消');
  const cs11 = (await dev.call('propose_change', { title: 'oops', items: [def({ target: 'x', percentile: 99, maximumMs: 1 })] })).v.id;
  check('cancel_change で取消', (await dev.call('cancel_change', { changeSetId: cs11 })).v.state === 'Cancelled');

  // ── history ─────────────────────────────────────────────────────────────
  section('監査履歴');
  const hist = (await http('alice', 'GET', '/api/history?limit=500')).body;
  check('全操作が認証主体つきで記録', hist.length > 30 && hist.every((h: Json) => h.actor), `${hist.length} 件, actors=${[...new Set(hist.map((h: Json) => h.actor))].join(',')}`);

  if (process.env.SCENARIO_VERBOSE) console.log(notes.join('\n'));
  expect(checks).toBe(55);
}, 300_000);
