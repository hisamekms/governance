// The contract tests DomainTrail generated from the model, run against this implementation (fast-check).
import { ChangeManagement, register } from '../../generated/domaintrail/tests/index.js';
import { changeSetCommands, makeChangeSetId, makeCheckName, makeFingerprint, makePrincipalId, makeRevision } from './change-set.js';

register(
  ChangeManagement.contract({
    make: {
      ChangeSetId: makeChangeSetId,
      PrincipalId: makePrincipalId,
      Fingerprint: makeFingerprint,
      CheckName: makeCheckName,
      Revision: makeRevision,
    },
    ChangeSet: changeSetCommands,
  }),
);
