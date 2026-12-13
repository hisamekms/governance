// Property-based tests of the composition algebra. These are tests over generated inputs, not proofs.
import { describe, expect, test } from 'vitest';
import fc from 'fast-check';
import { CHANGE_AUTHORITIES, EXISTENCES, REPRESENTATIONS, RETENTIONS, ROLES, type RuleEffect } from '@governance/contracts';
import { EMPTY_EFFECT, effectOf, join, joinAll, relaxedAspects, toEffectivePolicy, type Effect } from './effect-lattice.js';

const ruleEffect: fc.Arbitrary<RuleEffect> = fc.record(
  {
    deny: fc.boolean(),
    changeAuthority: fc.constantFrom(...CHANGE_AUTHORITIES),
    approvals: fc.array(fc.record({ role: fc.constantFrom(...ROLES), humanOnly: fc.boolean() }), { maxLength: 3 }),
    checks: fc.uniqueArray(fc.constantFrom('unit', 'mbt', 'dt-check', 'pbt', 'review'), { maxLength: 3 }),
    representations: fc.uniqueArray(fc.constantFrom(...REPRESENTATIONS), { maxLength: 2 }),
    canonical: fc.constantFrom(...REPRESENTATIONS),
    existence: fc.constantFrom(...EXISTENCES),
    retention: fc.constantFrom(...RETENTIONS),
  },
  { requiredKeys: [] },
);
const effect: fc.Arbitrary<Effect> = fc.tuple(ruleEffect, fc.constantFrom('p1@1', 'p2@3', 'p3@1')).map(([r, s]) => effectOf(r, s));
const eq = (a: Effect, b: Effect): void => {
  expect(a).toEqual(b);
};

describe('effect lattice', () => {
  test('join is commutative', () => fc.assert(fc.property(effect, effect, (a, b) => { eq(join(a, b), join(b, a)); })));
  test('join is associative', () => fc.assert(fc.property(effect, effect, effect, (a, b, c) => { eq(join(join(a, b), c), join(a, join(b, c))); })));
  test('join is idempotent', () => fc.assert(fc.property(effect, (a) => { eq(join(a, a), a); })));
  test('the empty effect is the identity', () => fc.assert(fc.property(effect, (a) => { eq(join(EMPTY_EFFECT, a), a); })));
  test('order and duplicates of rules do not matter', () =>
    fc.assert(fc.property(fc.array(effect, { maxLength: 6 }), (xs) => { eq(joinAll(xs), joinAll([...xs].reverse().concat(xs))); })));
  test('adding a rule never relaxes (monotone)', () =>
    fc.assert(
      fc.property(fc.array(effect, { maxLength: 5 }), effect, (xs, extra) => {
        const before = toEffectivePolicy(joinAll(xs));
        const after = toEffectivePolicy(joinAll([...xs, extra]));
        expect(relaxedAspects(before, after)).toEqual([]);
      }),
    ));
  test('removing a rule is reported as a relaxation whenever it changes the result', () =>
    fc.assert(
      fc.property(fc.array(effect, { maxLength: 5 }), effect, (xs, extra) => {
        const strict = toEffectivePolicy(joinAll([...xs, extra]));
        const loose = toEffectivePolicy(joinAll(xs));
        const { sources: _s1, ...a } = strict;
        const { sources: _s2, ...b } = loose;
        const bothBlocked = a.conflicts.length > 0 && a.conflicts.every((c) => b.conflicts.includes(c));
        if (!bothBlocked && JSON.stringify(a) !== JSON.stringify(b)) expect(relaxedAspects(strict, loose).length).toBeGreaterThan(0);
      }),
    ));
});

describe('composition rules', () => {
  const combine = (...rs: RuleEffect[]) => toEffectivePolicy(joinAll(rs.map((r) => effectOf(r))));
  test('one deny denies', () => expect(combine({ checks: ['unit'] }, { deny: true }).denied).toBe(true));
  test('approvals accumulate; human-only subsumes', () =>
    expect(combine({ approvals: [{ role: 'reviewer', humanOnly: false }] }, { approvals: [{ role: 'reviewer', humanOnly: true }, { role: 'domain_owner', humanOnly: false }] }).approvals)
      .toEqual([{ role: 'domain_owner', humanOnly: false }, { role: 'reviewer', humanOnly: true }]));
  test('checks are a union', () => expect(combine({ checks: ['unit'] }, { checks: ['mbt'] }).checks).toEqual(['mbt', 'unit']));
  test('representations are an intersection; empty is a conflict', () => {
    expect(combine({ representations: ['typed-json', 'domaintrail'] }, { representations: ['domaintrail'] }).representations).toEqual(['domaintrail']);
    expect(combine({ representations: ['typed-json'] }, { representations: ['domaintrail'] }).conflicts).toContain('representations: no common representation');
  });
  test('canonical must be unique', () => expect(combine({ canonical: 'typed-json' }, { canonical: 'domaintrail' }).conflicts.length).toBe(1));
  test('required with optional is required; with prohibited a conflict', () => {
    expect(combine({ existence: 'required' }, { existence: 'optional' }).existence).toBe('required');
    expect(combine({ existence: 'required' }, { existence: 'prohibited' }).conflicts).toContain('existence: required and prohibited');
  });
  test('persistent wins over transient', () => expect(combine({ retention: 'transient' }, { retention: 'persistent' }).retention).toBe('persistent'));
  test('the strictest change authority wins', () =>
    expect(combine({ changeAuthority: 'ai_review' }, { changeAuthority: 'human_approval' }, { changeAuthority: 'autonomous' }).changeAuthority).toBe('human_approval'));
});
