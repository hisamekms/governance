// The initial definition types and their schemas, offered for a project to adopt (registered through a ChangeSet
// like any other governed change). Schemas are written with TypeBox and stored as plain JSON Schema 2020-12.
import { Type, type TSchema } from 'typebox';
import type { DefinitionType, SchemaRecord } from '@governance/contracts';

const closed = { additionalProperties: false } as const;
const json = (s: TSchema): Record<string, unknown> => JSON.parse(JSON.stringify(s)) as Record<string, unknown>;

const Goal = Type.Object(
  {
    statement: Type.String({ minLength: 1, maxLength: 500, description: 'the business outcome, in natural language' }),
    rationale: Type.String({ maxLength: 2000 }),
    measures: Type.Array(Type.Object({ name: Type.String({ minLength: 1 }), target: Type.String({ minLength: 1 }) }, closed), { maxItems: 20 }),
  },
  closed,
);
const Latency = Type.Object(
  {
    target: Type.String({ minLength: 1, maxLength: 200, description: 'operation or endpoint' }),
    percentile: Type.Union([Type.Literal(50), Type.Literal(90), Type.Literal(95), Type.Literal(99)]),
    maximumMs: Type.Number({ exclusiveMinimum: 0, maximum: 600000 }),
    requestsPerSecond: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  closed,
);
const Availability = Type.Object(
  {
    target: Type.String({ minLength: 1, maxLength: 200 }),
    objectivePercent: Type.Number({ minimum: 0, maximum: 100 }),
    windowDays: Type.Integer({ minimum: 1, maximum: 366 }),
  },
  closed,
);
const Dependency = Type.Object(
  {
    from: Type.String({ minLength: 1, maxLength: 200, description: 'module path or glob' }),
    allowed: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 50 }),
    forbidden: Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 50 }),
    rationale: Type.String({ maxLength: 2000 }),
  },
  closed,
);
const Technology = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 100 }),
    versionRange: Type.Optional(Type.String({ maxLength: 50 })),
    status: Type.Union([Type.Literal('adopt'), Type.Literal('trial'), Type.Literal('hold'), Type.Literal('forbidden')]),
    rationale: Type.String({ maxLength: 2000 }),
  },
  closed,
);
const DataResidency = Type.Object(
  {
    dataClass: Type.String({ minLength: 1, maxLength: 100 }),
    allowedRegions: Type.Array(Type.String({ pattern: '^[a-z]{2}(-[a-z0-9]+)*$' }), { minItems: 1, maxItems: 30 }),
    rationale: Type.String({ maxLength: 2000 }),
  },
  closed,
);

const schema = (id: string, description: string, s: TSchema): SchemaRecord => ({ id, version: 1, description, schema: json(s) });
export const STANDARD_SCHEMAS: readonly SchemaRecord[] = [
  schema('business.goal', 'A business goal and how it is measured.', Goal),
  schema('application.latency', 'A latency objective of an operation.', Latency),
  schema('application.availability', 'An availability objective.', Availability),
  schema('architecture.dependency', 'Allowed and forbidden module dependencies.', Dependency),
  schema('architecture.technology', 'A technology decision.', Technology),
  schema('security.data_residency', 'Where a class of data may be stored and processed.', DataResidency),
];

const typed = (id: string, subject: string, semantics: DefinitionType['semantics'], description: string): DefinitionType => ({
  id, subject, semantics, representation: 'typed-json', schema: { id, version: 1 }, description,
});
const dt = (id: string, semantics: DefinitionType['semantics'], description: string): DefinitionType => ({
  id, subject: 'business', semantics, representation: 'domaintrail', description,
});
export const STANDARD_DEFINITION_TYPES: readonly DefinitionType[] = [
  typed('business.goal', 'business', 'goal', 'Business goals; natural language only for purpose and rationale.'),
  dt('business.structure', 'structure', 'Bounded contexts, aggregates, entities, values and states (canonical in DomainTrail).'),
  dt('business.behavior', 'behavior', 'Commands, transitions and reactions (canonical in DomainTrail).'),
  dt('business.invariant', 'constraint', 'Invariants and command requirements (canonical in DomainTrail).'),
  dt('business.contract', 'contract', 'Events and errors exchanged across contexts (canonical in DomainTrail).'),
  typed('application.latency', 'application', 'quality', 'Latency objectives.'),
  typed('application.availability', 'application', 'quality', 'Availability objectives.'),
  typed('architecture.dependency', 'architecture', 'constraint', 'Module dependency rules.'),
  typed('architecture.technology', 'architecture', 'decision', 'Technology decisions.'),
  typed('security.data_residency', 'security', 'constraint', 'Data residency constraints.'),
];
