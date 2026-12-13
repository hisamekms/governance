// The contract tests DomainTrail generated from models/governance/policy.dt, run against this implementation.
import { Governance, register } from '../../generated/domaintrail/tests/index.js';
import { bindingCommands, makeBindingId, makePolicyId, makeScopeKey, policyCommands } from './lifecycle.js';

register(
  Governance.contract({
    make: { PolicyId: makePolicyId, BindingId: makeBindingId, ScopeKey: makeScopeKey },
    Policy: policyCommands,
    Binding: bindingCommands,
  }),
);
