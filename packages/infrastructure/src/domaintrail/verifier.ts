// A verifier Governance runs itself: `dt check` on the candidate model of each repository of the change set.
// It is a Verification Provider, separate from the model reader that serves as Representation Provider.
import type { ExternalCandidate } from '@governance/contracts';
import type { ChangeManagement } from '@governance/core';
import type { GitChangeDiscovery } from '../git/discovery.js';

/** Checks only Governance's own verifiers report; no external principal can be assigned to them. */
export const BUILT_IN_CHECKS: readonly string[] = ['dt-check'];

export class DtCheckVerifier implements ChangeManagement.VerificationProvider {
  readonly principalId = 'system.dt-check';
  readonly checks = ['dt-check'] as const;

  constructor(private readonly discovery: GitChangeDiscovery, private readonly modelRepositories: readonly string[]) {}

  async verify(_check: string, candidates: readonly ExternalCandidate[]) {
    const relevant = candidates.filter((c) => this.modelRepositories.includes(c.repository));
    if (!relevant.length) return { passed: false, detail: 'no candidate with a DomainTrail model to check' };
    const results = await Promise.all(relevant.map(async (c) => ({ c, r: await this.discovery.checkModel(c.repository, c.candidate) })));
    return {
      passed: results.every((x) => x.r.passed),
      detail: results.map((x) => `${x.c.repository}@${x.c.candidate.slice(0, 12)}: ${x.r.detail}`).join('; '),
    };
  }
}
