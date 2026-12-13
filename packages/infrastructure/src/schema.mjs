// Optional production adapter; no fallback that silently accepts invalid schemas.
export async function createSchemaValidator(entries) {
 const {default:Ajv2020}=await import('ajv/dist/2020.js');
 const ajv=new Ajv2020({strict:true,allErrors:true});
 const compiled=new Map(entries.map(e=>[`${e.type}@${e.version}`,ajv.compile(e.schema)]));
 return {validate(type,version,payload){const v=compiled.get(`${type}@${version}`);if(!v)return ['Unknown schema'];return v(payload)?[]:v.errors.map(e=>`${e.instancePath}: ${e.message}`);}};
}
