import { describe, expect, test } from 'vitest';
import Ajv2020 from 'ajv/dist/2020.js';
import { jsonSchemas, toJsonSchema, ChangeItem, parseScopeKey, scopeKey } from './index.js';

describe('public contracts', () => {
  test('every contract compiles as JSON Schema 2020-12 under Ajv strict mode', () => {
    const ajv = new Ajv2020.default({ strict: true, allErrors: true });
    for (const [name, schema] of Object.entries(jsonSchemas)) {
      expect(() => ajv.compile(toJsonSchema(schema)), name).not.toThrow();
    }
  });
  test('unknown properties are rejected', () => {
    const ajv = new Ajv2020.default({ strict: true });
    const v = ajv.compile(toJsonSchema(ChangeItem));
    expect(v({ op: 'binding.remove', id: 'b1', expectedRevision: 1 })).toBe(true);
    expect(v({ op: 'binding.remove', id: 'b1', expectedRevision: 1, role: 'administrator' })).toBe(false);
  });
  test('scope keys round-trip', () => {
    const ref = { provider: 'dt', namespace: 'aggregate', externalId: 'ChangeManagement.ChangeSet' };
    expect(parseScopeKey(scopeKey(ref))).toEqual(ref);
    expect(parseScopeKey('bad key')).toBeUndefined();
  });
});
