// Impact rules are set only through the admin CLI; malformed rules are refused rather than guessed.
import { expect, test } from 'vitest';
import { parseImpactRule } from './admin-cli.js';

test('impact rules: a glob, optional operations and an impact', () => {
  expect(parseImpactRule('docs/**=editorial')).toEqual({ pattern: 'docs/**', impact: 'editorial' });
  expect(parseImpactRule('tests/**:create=compatible')).toEqual({ pattern: 'tests/**', operations: ['create'], impact: 'compatible' });
  expect(parseImpactRule('a/*.md:create,update=editorial')).toEqual({ pattern: 'a/*.md', operations: ['create', 'update'], impact: 'editorial' });
});

test('malformed impact rules are refused', () => {
  expect(() => parseImpactRule('docs/**')).toThrow(/expected glob/);
  expect(() => parseImpactRule('docs/**=harmless')).toThrow(/invalid impact harmless/);
  expect(() => parseImpactRule('docs/**:edit=editorial')).toThrow(/invalid operations edit/);
  expect(() => parseImpactRule(':create=editorial')).toThrow(/invalid operations/);
});
