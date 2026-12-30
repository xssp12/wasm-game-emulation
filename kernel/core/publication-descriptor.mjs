// Retain the original consumed metadata association; do not freeze or change the descriptor schema.
const branches=['version','buildId','cpuState','threadBlock','process','flagState'];
function properties(value,keys) {
 const entries=[];
 for(const key of keys) {
  const property=Object.getOwnPropertyDescriptor(value,key);
  if(!property||!Object.hasOwn(property,'value'))return null;
  entries.push([key,property.value]);
 }
 return entries;
}
export function capturePublicationDescriptor(descriptor) {
 const root=properties(descriptor,branches);if(!root)return null;
 const records=[{owner:descriptor,entries:root,complete:false}],seen=new Set([descriptor]);
 for(let index=0;index<records.length;index++) {
  for(const [,value] of records[index].entries) {
   if(!value||typeof value!=='object'||seen.has(value))continue;
   const keys=Reflect.ownKeys(value),entries=properties(value,keys);if(!entries)return null;
   seen.add(value);records.push({owner:value,entries,complete:true});
  }
 }
 return records;
}
export function matchesPublicationDescriptor(records) {
 for(const {owner,entries,complete} of records) {
  if(complete&&Reflect.ownKeys(owner).length!==entries.length)return false;
  for(const [key,value] of entries) {
   const property=Object.getOwnPropertyDescriptor(owner,key);
   if(!property||!Object.hasOwn(property,'value')||property.value!==value)return false;
  }
 }
 return true;
}
