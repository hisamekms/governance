// Model-based tests generated from the DomainTrail model: random command sequences, checked against the
// generated transition validator. Here with the pure adapter (the domain decisions alone); the persistence
// adapter is exercised in packages/infrastructure.
import { describe, expect, test } from 'vitest';
import { modelBased, pureAdapter } from 'domaintrail/testing';
import { ChangeManagement as Specs } from '../../generated/domaintrail/tests/index.js';
import { changeSetCommands } from './change-set.js';

describe('ChangeSet model-based', () => {
  test('sequences and rejections hold against the generated model', async () => {
    const details: { property: string }[] = [];
    await modelBased(Specs.ChangeSetModelSpec, pureAdapter(changeSetCommands, Specs.ChangeSetModelSpec), {
      seed: 20261213,
      runs: 60,
      maxCommands: 14,
      weights: { approve: 3, recordEvidence: 3, evaluate: 2 },
      onRunDetails: (d) => details.push(d),
    });
    expect(details.map((d) => d.property)).toEqual(['sequences', 'rejections']);
  });
});
