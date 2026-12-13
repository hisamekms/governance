export type Scope = string;
export type Operation = 'create'|'update'|'delete'|'move';
export type Target = 'definition'|'implementation'|'policy'|'binding'|'schema';
export type Role = 'agent'|'reviewer'|'owner'|'administrator'|'verifier';
export interface Actor { id:string; role:Role }
export interface Rule { target?:Target; definitionType?:string; operation?:Operation; deny?:boolean; approvals?:Role[]; checks?:string[]; representations?:string[]; existence?:'required'|'optional'|'prohibited'; retention?:'persistent'|'transient' }
export interface Policy { id:string; revision:number; rules:Rule[] }
export interface Binding { id:string; policyId:string; scope:Scope; descendants:boolean }
export interface Snapshot { revision:number; scopes:Record<Scope,Scope|null>; policies:Policy[]; bindings:Binding[] }
export interface Change { scope:Scope; target:Target; operation:Operation; definitionType?:string; impact:'known'|'unknown' }
export interface Effective { denied:boolean; conflicts:string[]; approvals:Role[]; checks:string[]; representations:string[]|null; existence:'required'|'optional'|'prohibited'; retention:'persistent'|'transient'; sources:string[] }
export interface RevisionSet { model:string; implementation:string; definitions:string; policy:number }
export interface Evaluation { fingerprint:string; base:RevisionSet; candidate:RevisionSet; changes:Change[]; effective:Effective[]; proposer:string }
export interface Evidence { fingerprint:string; check:string; issuer:Actor; passed:boolean }
export interface Approval { fingerprint:string; actor:Actor }
