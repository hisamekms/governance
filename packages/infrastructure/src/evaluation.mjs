import {createHash} from 'node:crypto';
import {resolve} from '../../../dist/core/src/governance/domain/resolver.js';
const canonical=x=>Array.isArray(x)?x.map(canonical):x!==null&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
export function evaluate(snapshot,base,candidate,changes,proposer){if(snapshot.revision!==base.policy)throw Error('Policy revision mismatch');const effective=changes.map(c=>resolve(snapshot,c));const input={base,candidate,changes,effective,proposer};return {...input,fingerprint:createHash('sha256').update(JSON.stringify(canonical(input))).digest('hex')};}
