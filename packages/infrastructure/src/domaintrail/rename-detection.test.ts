// Renames and moves of DomainTrail elements are detected from the models themselves, and only when unambiguous.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { Governance } from '@governance/core';
import { GitChangeDiscovery, modelChanges } from '../git/discovery.js';

const agg = (name: string, extra = '') => `  aggregate ${name} {
    id: ${name}Key
    amount: Int
    invariant positive { amount > 0${extra} }
    state Open
    create command open(id: ${name}Key, amount: Int) -> Open
      changes id = id, amount = amount
  }
  id ${name}Key: UUID
`;
const ctx = (name: string, body: string) => `context ${name} {\n${body}}\n`;

let dir: string;
let repo: string;
let base: string;
const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' }).trim();
const at = (model: string) => {
  git('checkout', '-q', '--detach', base);
  writeFileSync(join(repo, 'model/m.dt'), model);
  git('commit', '-q', '-am', 'change');
  return git('rev-parse', 'HEAD');
};
const discovery = () => new GitChangeDiscovery([{ id: 'app', path: repo, ref: 'refs/heads/main', modelRoot: '.', scopeMount: Governance.ROOT_SCOPE, pathRules: [], testPatterns: [] }]);
const summary = async (candidate: string) =>
  (await discovery().assess([{ repository: 'app', base, candidate }])).changes.map((c) => `${c.operation}:${c.scope.externalId}${c.successor ? `->${c.successor.externalId}` : ''}${c.definitionType ? `:${c.definitionType}` : ''}`).sort();

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'gov-rename-'));
  repo = join(dir, 'r');
  mkdirSync(join(repo, 'model'), { recursive: true });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'domaintrail.jsonc'), '{}');
  writeFileSync(join(repo, 'model/m.dt'), ctx('Billing', agg('Invoice') + agg('Refund')) + ctx('Payments', agg('Transfer')));
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  base = git('rev-parse', 'HEAD');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test('an aggregate renamed within its context', async () => {
  // The id type is renamed along with it, as authors usually do; the shape ignores the aggregate's own name only.
  const c = at(ctx('Billing', agg('Invoice').replaceAll('aggregate Invoice', 'aggregate Bill') + agg('Refund')) + ctx('Payments', agg('Transfer')));
  expect(await summary(c)).toEqual(['rename:Billing.Invoice->Billing.Bill']);
});

test('an aggregate moved to another context', async () => {
  const c = at(ctx('Billing', agg('Refund')) + ctx('Payments', agg('Transfer') + agg('Invoice')));
  const s = await summary(c);
  expect(s).toEqual(expect.arrayContaining(['move:Billing.Invoice->Payments.Invoice']));
  // The aggregate itself is not reported as deleted; its id type, a context-level element, moved as delete + create.
  expect(s.filter((x) => x.startsWith('delete:'))).toEqual(['delete:Billing:business.structure']);
});

test('a context renamed as a whole', async () => {
  const c = at(ctx('Invoicing', agg('Invoice') + agg('Refund')) + ctx('Payments', agg('Transfer')));
  expect(await summary(c)).toEqual(
    expect.arrayContaining(['rename:Billing->Invoicing', 'rename:Billing.Invoice->Invoicing.Invoice', 'rename:Billing.Refund->Invoicing.Refund']),
  );
  expect((await summary(c)).some((s) => s.startsWith('delete:'))).toBe(false);
});

test('renamed and changed at once: not a rename, but delete and create', async () => {
  const c = at(ctx('Billing', agg('Bill', ' && amount < 10') + agg('Refund')) + ctx('Payments', agg('Transfer')));
  const s = await summary(c);
  expect(s.some((x) => x.startsWith('rename:'))).toBe(false);
  expect(s).toEqual(expect.arrayContaining(['delete:Billing.Invoice:business.invariant', 'create:Billing.Bill:business.invariant']));
});

test('ambiguous: two removed and two added with the same shape are not paired', () => {
  // Not producible by a valid model (each aggregate has its own id type), so checked on synthetic snapshots.
  const snap = (names: string[]) => ({
    contexts: [{ name: 'Billing' }],
    aggregates: names.map((n) => ({ id: `Billing.${n}`, context: 'Billing', shape: 'same' })),
    facets: names.map((n) => ({ id: `Billing.${n}#structure`, definitionType: 'business.structure' as const, scope: { namespace: 'aggregate' as const, externalId: `Billing.${n}` }, digest: n, editorialDigest: n, shapeDigest: 's', label: n })),
  });
  const changes = modelChanges(snap(['A', 'B']), snap(['C', 'D']), 'app');
  expect(changes.some((c) => c.operation === 'rename' || c.operation === 'move')).toBe(false);
  expect(changes.map((c) => c.operation).sort()).toEqual(['create', 'create', 'delete', 'delete']);
});
