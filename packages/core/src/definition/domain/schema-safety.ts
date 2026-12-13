// Limits on the JSON Schemas that may be registered. A schema is data, never code: no external references, bounded
// size and depth, short regular expressions without nested quantifiers, and closed objects (no undefined properties).
// The regex check is a conservative heuristic against catastrophic backtracking, not a proof of linear-time matching.

export const SCHEMA_LIMITS = { maxBytes: 64 * 1024, maxDepth: 24, maxPatternLength: 256, maxNodes: 4000 } as const;

const FORBIDDEN_KEYWORDS = ['$dynamicRef', '$dynamicAnchor', '$recursiveRef', '$recursiveAnchor', 'contentSchema'];
const ALLOWED_FORMATS = ['date', 'date-time', 'time', 'email', 'uri', 'uuid', 'duration'];

/** Patterns like (a+)+, (a*)*, (a|aa)+ and back-references are refused. */
export function unsafePattern(pattern: string): string | undefined {
  if (pattern.length > SCHEMA_LIMITS.maxPatternLength) return `pattern longer than ${SCHEMA_LIMITS.maxPatternLength}`;
  if (/\\[1-9]|\\k</.test(pattern)) return 'back-references are not allowed';
  if (/\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)[+*{]/.test(pattern)) return 'nested quantifiers are not allowed';
  if (/\((?:[^()\\]|\\.)*\|(?:[^()\\]|\\.)*\)[+*{]/.test(pattern)) return 'quantified alternation is not allowed';
  try {
    new RegExp(pattern, 'u');
  } catch {
    return 'not a valid regular expression';
  }
  return undefined;
}

export function schemaSafetyProblems(schema: unknown): string[] {
  const problems: string[] = [];
  let bytes: number;
  try {
    bytes = JSON.stringify(schema).length;
  } catch {
    return ['schema is not JSON'];
  }
  if (bytes > SCHEMA_LIMITS.maxBytes) problems.push(`schema larger than ${SCHEMA_LIMITS.maxBytes} bytes`);
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return ['schema must be an object'];
  const root = schema as Record<string, unknown>;
  if (root.$schema !== undefined && root.$schema !== 'https://json-schema.org/draft/2020-12/schema')
    problems.push('$schema must be JSON Schema 2020-12');
  if (root.type !== 'object') problems.push('the root of a definition schema must be an object');
  let nodes = 0;
  const visit = (node: unknown, path: string, depth: number) => {
    if (++nodes > SCHEMA_LIMITS.maxNodes) return;
    if (depth > SCHEMA_LIMITS.maxDepth) {
      problems.push(`${path}: deeper than ${SCHEMA_LIMITS.maxDepth}`);
      return;
    }
    if (Array.isArray(node)) return node.forEach((n, i) => visit(n, `${path}/${i}`, depth + 1));
    if (node === null || typeof node !== 'object') return;
    const o = node as Record<string, unknown>;
    for (const k of FORBIDDEN_KEYWORDS) if (k in o) problems.push(`${path}: ${k} is not allowed`);
    if (typeof o.$ref === 'string' && !o.$ref.startsWith('#/')) problems.push(`${path}: only local $ref (#/...) is allowed`);
    if (typeof o.$id === 'string' && path !== '') problems.push(`${path}: nested $id is not allowed`);
    if (typeof o.pattern === 'string') {
      const p = unsafePattern(o.pattern);
      if (p) problems.push(`${path}/pattern: ${p}`);
    }
    if (o.patternProperties !== undefined) problems.push(`${path}: patternProperties is not allowed`);
    if (typeof o.format === 'string' && !ALLOWED_FORMATS.includes(o.format)) problems.push(`${path}: format ${o.format} is not allowed`);
    const isObject = o.type === 'object' || o.properties !== undefined;
    if (isObject && o.additionalProperties !== false && o.unevaluatedProperties !== false)
      problems.push(`${path || '/'}: objects must set additionalProperties: false`);
    for (const [k, v] of Object.entries(o)) if (typeof v === 'object' && v !== null && k !== 'const' && k !== 'enum' && k !== 'examples' && k !== 'default') visit(v, `${path}/${k}`, depth + 1);
  };
  visit(schema, '', 0);
  if (nodes > SCHEMA_LIMITS.maxNodes) problems.push(`schema has more than ${SCHEMA_LIMITS.maxNodes} nodes`);
  return [...new Set(problems)];
}
