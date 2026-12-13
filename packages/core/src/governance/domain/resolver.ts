import type { Snapshot, Change, Effective, Rule } from '../../../../contracts/src/index.js';
const unique = <T extends string>(xs:T[]):T[] => [...new Set(xs)].sort();
export function ancestry(snapshot:Snapshot, scope:string):string[] {
 const result:string[]=[]; let current:string|null=scope;
 while(current!==null){ if(result.includes(current)||!Object.hasOwn(snapshot.scopes,current)) throw new Error('Unresolved scope or cycle: '+current); result.push(current); current=snapshot.scopes[current]!; }
 return result;
}
export function combine(rules:Rule[], sources:string[]=[]):Effective {
 const reps=rules.flatMap(r=>r.representations===undefined?[]:[unique(r.representations)]);
 const representations=reps.length?reps.reduce((a,b)=>a.filter(x=>b.includes(x))):null;
 const required=rules.some(r=>r.existence==='required'), prohibited=rules.some(r=>r.existence==='prohibited');
 const conflicts:string[]=[]; if(required&&prohibited) conflicts.push('existence conflict'); if(representations?.length===0) conflicts.push('no common representation');
 return {denied:rules.some(r=>r.deny===true),conflicts,approvals:unique(rules.flatMap(r=>r.approvals??[])),checks:unique(rules.flatMap(r=>r.checks??[])),representations,existence:required?'required':prohibited?'prohibited':'optional',retention:rules.some(r=>r.retention==='persistent')?'persistent':'transient',sources:unique(sources)};
}
export function resolve(snapshot:Snapshot, change:Change):Effective {
 const chain=ancestry(snapshot,change.scope); const rules:Rule[]=[]; const sources:string[]=[];
 for(const b of snapshot.bindings){
  if(!Object.hasOwn(snapshot.scopes,b.scope)) throw new Error('Dangling binding: '+b.id);
  if(b.scope!==change.scope&&!(b.descendants&&chain.includes(b.scope))) continue;
  const p=snapshot.policies.find(p=>p.id===b.policyId); if(!p) throw new Error('Missing policy: '+b.policyId);
  sources.push(`${p.id}@${p.revision}`);
  rules.push(...p.rules.filter(r=>(!r.target||r.target===change.target)&&(!r.definitionType||r.definitionType===change.definitionType)&&(!r.operation||r.operation===change.operation)));
 }
 const result=combine(rules,sources);
 if(!sources.length) result.conflicts.push('No applicable policy');
 if(change.impact==='unknown') result.conflicts.push('Unknown impact');
 // Immutable bootstrap protection; not configurable by agents.
 if(['policy','binding','schema'].includes(change.target)) result.approvals=unique([...result.approvals,'administrator']);
 return result;
}
