export interface Definition { id:string; type:string; schemaVersion:number; scope:string; payload:unknown; status:'active'|'retired'; retention:'persistent'|'transient' }
export interface SchemaValidator { validate(type:string, version:number, payload:unknown): string[] }
export function validateDefinition(d:Definition, validator:SchemaValidator, scopes:ReadonlySet<string>):string[]{
 return [...(!d.id?['Missing id']:[]),...(!scopes.has(d.scope)?['Unknown scope']:[]),...validator.validate(d.type,d.schemaVersion,d.payload)];
}
