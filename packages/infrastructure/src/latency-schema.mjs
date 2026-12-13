import {Type} from '@sinclair/typebox';
export const latencySchema=Type.Object({target:Type.String({minLength:1}),percentile:Type.Union([Type.Literal(95),Type.Literal(99)]),maximumMs:Type.Number({exclusiveMinimum:0}),requestsPerSecond:Type.Integer({minimum:1})},{additionalProperties:false});
