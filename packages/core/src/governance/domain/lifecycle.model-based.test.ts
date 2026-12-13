// Model-based tests generated from models/governance/policy.dt: random command sequences against the model.
import { describe, expect, test } from 'vitest';
import { modelBased, pureAdapter } from 'domaintrail/testing';
import { Governance as Specs } from '../../generated/domaintrail/tests/index.js';
import { bindingCommands, policyCommands } from './lifecycle.js';

describe('Policy and Binding model-based', () => {
  test('Policy sequences and rejections hold against the generated model', async () => {
    const details: { property: string }[] = [];
    await modelBased(Specs.PolicyModelSpec, pureAdapter(policyCommands, Specs.PolicyModelSpec), { seed: 20261213, runs: 60, maxCommands: 10, onRunDetails: (d) => details.push(d) });
    expect(details.map((d) => d.property)).toEqual(['sequences', 'rejections']);
  });
  test('Binding sequences and rejections hold against the generated model', async () => {
    const details: { property: string }[] = [];
    await modelBased(Specs.BindingModelSpec, pureAdapter(bindingCommands, Specs.BindingModelSpec), { seed: 20261213, runs: 60, maxCommands: 10, onRunDetails: (d) => details.push(d) });
    expect(details.map((d) => d.property)).toEqual(['sequences', 'rejections']);
  });
});
