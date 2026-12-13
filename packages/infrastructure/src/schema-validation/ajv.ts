// Structural validation with Ajv (JSON Schema 2020-12, strict mode). Schemas are data registered through change
// sets and safety-checked first; no caller can register executable validators. Compiled schemas are cached by content.
import { createHash } from 'node:crypto';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { Definition } from '@governance/core';

export class AjvSchemaValidator implements Definition.SchemaValidator {
  private readonly cache = new Map<string, ValidateFunction | string>();

  private compile(schema: Record<string, unknown>): ValidateFunction | string {
    const key = createHash('sha256').update(JSON.stringify(schema)).digest('hex');
    let v = this.cache.get(key);
    if (!v) {
      const ajv = new Ajv2020({ strict: true, allErrors: true, validateFormats: true, $data: false, allowUnionTypes: true });
      (addFormats as unknown as (a: Ajv2020) => void)(ajv);
      try {
        const { $id: _id, ...rest } = schema;
        v = ajv.compile(rest);
      } catch (e) {
        v = e instanceof Error ? e.message : String(e);
      }
      this.cache.set(key, v);
    }
    return v;
  }

  checkSchema(schema: Record<string, unknown>): string[] {
    const v = this.compile(schema);
    return typeof v === 'string' ? [`invalid schema: ${v}`] : [];
  }

  validate(schema: Record<string, unknown>, payload: unknown): string[] {
    const v = this.compile(schema);
    if (typeof v === 'string') return [`invalid schema: ${v}`];
    return v(payload) ? [] : (v.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? 'is invalid'}${e.params && 'additionalProperty' in e.params ? ` (${String(e.params.additionalProperty)})` : ''}`);
  }
}
