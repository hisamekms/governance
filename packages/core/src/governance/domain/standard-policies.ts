// The standard policy set, offered for a project to review and adopt. Nothing here is active until a ChangeSet
// that puts and binds it is approved and committed. Formal verification is not imposed everywhere: stronger
// checks are bound only where the policy says so.
import type { PolicyInput } from '@governance/contracts';

export const STANDARD_POLICIES: readonly PolicyInput[] = [
  {
    id: 'baseline',
    title: 'Baseline',
    rationale: 'Every change is reviewed by someone other than its proposer and keeps the build green.',
    rules: [
      { selector: { targets: ['implementation', 'test'] }, effect: { changeAuthority: 'ai_review', checks: ['build', 'unit-tests'] } },
      { selector: { targets: ['model'] }, effect: { changeAuthority: 'ai_review', checks: ['dt-check'] } },
      { selector: { targets: ['definition'] }, effect: { changeAuthority: 'ai_review' } },
      { selector: { targets: ['model'], definitionTypes: ['business.structure', 'business.behavior', 'business.invariant', 'business.contract'] }, effect: { representations: ['domaintrail'], canonical: 'domaintrail', retention: 'persistent' } },
    ],
  },
  {
    id: 'policy-protection',
    title: 'Policy Protection',
    rationale: 'Changes to what is governed, and how, are decided by a human administrator.',
    rules: [
      {
        selector: { targets: ['policy', 'binding', 'scope', 'definition_type', 'schema'] },
        effect: { changeAuthority: 'human_approval', approvals: [{ role: 'administrator', humanOnly: true }] },
      },
    ],
  },
  {
    id: 'domain-integrity',
    title: 'Domain Integrity',
    rationale: 'Business rules are canonical in DomainTrail; a breaking change to them needs the domain owner.',
    rules: [
      { selector: { targets: ['model'], definitionTypes: ['business.invariant', 'business.contract'], impacts: ['breaking', 'unknown'] }, effect: { changeAuthority: 'human_approval', checks: ['contract-tests'] } },
      { selector: { targets: ['model'], definitionTypes: ['business.behavior'] }, effect: { checks: ['contract-tests'] } },
    ],
  },
  {
    id: 'monetary-integrity',
    title: 'Monetary Integrity',
    rationale: 'Money is never lost or created by a defect: invariants are checked by model-based tests.',
    rules: [
      { selector: { targets: ['model', 'implementation'] }, effect: { checks: ['model-based-tests', 'property-tests'] } },
      { selector: { targets: ['model'], definitionTypes: ['business.invariant'] }, effect: { changeAuthority: 'human_approval', existence: 'required' } },
    ],
  },
  {
    id: 'privacy',
    title: 'Privacy',
    rationale: 'Personal data stays where the data residency definitions allow.',
    rules: [
      { selector: { targets: ['definition'], definitionTypes: ['security.data_residency'] }, effect: { changeAuthority: 'human_approval', existence: 'required', retention: 'persistent' } },
      { selector: { targets: ['implementation'] }, effect: { checks: ['privacy-scan'] } },
    ],
  },
  {
    id: 'external-integration',
    title: 'External Integration',
    rationale: 'Contracts with other systems change only with their owner and contract tests.',
    rules: [{ selector: { targets: ['model'], definitionTypes: ['business.contract'] }, effect: { approvals: [{ role: 'domain_owner', humanOnly: true }], checks: ['contract-tests'] } }],
  },
  {
    id: 'architecture',
    title: 'Architecture',
    rationale: 'Layering and dependency rules are checked mechanically.',
    rules: [
      { selector: { targets: ['implementation'] }, effect: { checks: ['dependency-rules'] } },
      { selector: { targets: ['definition'], definitionTypes: ['architecture.dependency', 'architecture.technology'] }, effect: { changeAuthority: 'human_approval', retention: 'persistent' } },
    ],
  },
];
