import type { Evaluation, Evidence, Approval, RevisionSet } from '../../../../contracts/src/index.js';
export function completion(e:Evaluation, current:RevisionSet, approvals:Approval[], evidence:Evidence[]):string[]{
 const reasons:string[]=[];
 if(JSON.stringify([current.model,current.implementation,current.definitions,current.policy])!==JSON.stringify([e.base.model,e.base.implementation,e.base.definitions,e.base.policy])) reasons.push('Stale base revision');
 if(!e.changes.length) reasons.push('Empty change set');
 if(e.changes.length!==e.effective.length) reasons.push('Incomplete evaluation');
 for(const p of e.effective){
  if(p.denied) reasons.push('Denied'); reasons.push(...p.conflicts);
  for(const role of p.approvals) if(!approvals.some(a=>a.fingerprint===e.fingerprint&&a.actor.role===role&&a.actor.id!==e.proposer)) reasons.push('Missing approval: '+role);
  for(const check of p.checks) if(!evidence.some(v=>v.fingerprint===e.fingerprint&&v.check===check&&v.passed&&v.issuer.role==='verifier'&&v.issuer.id!==e.proposer)) reasons.push('Missing evidence: '+check);
 }
 return [...new Set(reasons)].sort();
}
