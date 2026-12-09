import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';

export async function consolidateHars(files,artifactDir,{removeSources=true}={}){
 if(!files.length)return null;
 const final=path.join(artifactDir,'all-branches.har'),temp=final+'.tmp';
 const out=await fs.open(temp,'w'),bodies=new Map(),incomplete=[];
 let first=true,index=0;
 try{
  await out.writeFile('{"log":{"version":"1.2","creator":{"name":"Fuzzer exploration","version":"1"},"entries":[');
  for(const file of files){
   const har=JSON.parse(await fs.readFile(file,'utf8'));
   if(har.log._captureIncomplete)incomplete.push({source:path.basename(file),...har.log._captureIncomplete});
   incomplete.push(...(har.log._incompleteSources||[]));
   const originals=har.log.entries.map(e=>structuredClone(e.response?.content||null));
   const resolveBody=(i,seen=new Set())=>{
    if(!Number.isInteger(i)||i<0||i>=originals.length||seen.has(i))return null;
    seen.add(i);const c=originals[i];
    if(typeof c?.text==='string'&&c.text.length)return c.text;
    return c?._bodyReference?resolveBody(c._bodyReference.entry,seen):null;
   };
   for(const [localIndex,entry] of har.log.entries.entries()){
    entry._sourceHar=entry._sourceHar||path.basename(file);
    entry._sourceHarPath=path.relative(artifactDir,file);
    const content=entry.response?.content;
    if(content?._bodyReference){
     const text=resolveBody(localIndex);delete content._bodyReference;
     if(text!==null)content.text=text;else content._bodyReferenceUnavailable='INVALID_SOURCE_REFERENCE';
    }
    if(content?.text){
     const hash=createHash('sha256').update(content.text).digest('hex');
     const key=(content.encoding||'text')+':'+hash;
     if(bodies.has(key)){content._bodyReference={entry:bodies.get(key),sha256:hash};content.text='';}
     else bodies.set(key,index);
    }
    await out.writeFile((first?'':',')+JSON.stringify(entry));first=false;index++;
   }
  }
  await out.writeFile('],"_incompleteSources":'+JSON.stringify(incomplete)+'}}');
  await out.close();await fs.rename(temp,final);
 }catch(error){await out.close().catch(()=>{});throw error;}
 if(removeSources)for(const file of files){
  const resolved=path.resolve(file),root=path.resolve(artifactDir)+path.sep;
  if(resolved!==path.resolve(final)&&resolved.startsWith(root))await fs.unlink(resolved);
 }
 return final;
}
