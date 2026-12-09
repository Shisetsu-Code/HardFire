import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {readThreeOaksOperations} from './protocol.js';
import {filterThreeOaksControls,assertThreeOaksDemoUrl} from './discovery.js';

const MAX=2000,roles=new Set(['purchase','antebet','purchase_menu','continuation','spin','base']);
const fields=['bet_per_line','lines','selected_mode','buy_spin_scatters_count','bet_factor','ante_bet'];
const hash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const blank=()=>({schema_version:1,protocol:[],controls:[],captures:[],truncated:false});
const safeParams=params=>Object.fromEntries(fields.filter(k=>Number.isFinite(params?.[k])).map(k=>[k,params[k]]));
function merge(left,right){
 const out=blank();out.truncated=Boolean(left?.truncated||right?.truncated);
 for(const key of ['protocol','controls','captures']){
  const seen=new Set();const rows=key==='controls'?[...right?.[key]||[],...left?.[key]||[]]:[...left?.[key]||[],...right?.[key]||[]];for(const row of rows){
   if(!row||typeof row!=='object')continue;
   // These files are evidence, not executable instructions or an exclusion list.
   if(key==='controls'&&(!roles.has(row.role)||typeof row.signature!=='string'||typeof row.scope!=='string'))continue;
   const id=key==='controls'?JSON.stringify([row.scope,row.signature,row.role]):JSON.stringify(row);if(seen.has(id))continue;seen.add(id);if(out[key].length<MAX)out[key].push(row);else out.truncated=true;
  }
 }
 return out;
}
export function threeOaksLearningScope(gameUrl){
 const parts=new URL(assertThreeOaksDemoUrl(gameUrl)).pathname.split('/').filter(Boolean);
 const slug=parts.at(-1)==='play'?parts.at(-2):parts.at(-1);
 return hash('three_oaks|'+slug);
}
export function trainThreeOaksHar(profile,entries,captureId){
 const observed=readThreeOaksOperations(entries);
 for(const operation of observed.operations.filter(o=>o.accepted)){
  const row={action:operation.action,kind:operation.kind,parameter_names:Object.keys(safeParams(operation.params)).sort(),values:safeParams(operation.params),capture:captureId,entry_index:operation.index};
  if(profile.protocol.length<MAX&&!profile.protocol.some(p=>JSON.stringify(p)===JSON.stringify(row)))profile.protocol.push(row);
 }
 if(!profile.captures.some(c=>c.sha256===captureId))profile.captures.push({sha256:captureId,entries:entries.length});
 return profile;
}
function signature(control){
 return hash({path:control.path,semantic:control.semantic??null,handlers:(control.handlers||[]).map(h=>({event:h.event,handler:h.handler})),sprites:[...control.sprite_names||[]].sort()});
}
export function createControlLearning(profile=blank(),scope='default',runId=randomUUID()){
 const model=merge(blank(),profile);
 const add=(control,role,evidence)=>{
  const row={scope,signature:signature(control),role,evidence};
  const index=model.controls.findIndex(c=>c.scope===scope&&c.signature===row.signature&&c.role===role);
  if(index>=0)model.controls[index]=row;
  else{if(model.controls.length>=MAX){model.controls.shift();model.truncated=true;}model.controls.push(row);}
 };
 const known=control=>{
  const matches=model.controls.filter(c=>c.scope===scope&&c.signature===signature(control));
  const positive=matches.filter(c=>c.role!=='base'&&c.role!=='spin');
  const values=[...new Set(positive.map(c=>c.role))];
  return values.length===1?values[0]:values.length>1?'mixed':undefined;
 };
 const api={
  observe(control,before,outcome){
   const after=outcome.snapshot;if(!after)return;
   const operations=(after.operation?.operations||[]).filter(o=>o.sequence>(before.operation?.sequence||0));
   // Attribute only the first newly acknowledged action, never later automatic bonus traffic.
   const first=operations[0];
   if(outcome.operation?.ok&&outcome.operation.modifier==='antebet'&&before.anteBet!==after.anteBet){
    add(control,'antebet',{run:runId,transition:'ANTEBET_CONFIRMED',params:safeParams(outcome.operation.request?.params)});
   }else if(first?.accepted){
    const trained=model.protocol.some(p=>p.action===first.action&&p.kind===first.kind);
    add(control,first.kind,{run:runId,entry_index:first.index,action:first.action,params:safeParams(first.params),trained_protocol:trained});
   }else if(!operations.length&&before.menuOpen!==true&&after.menuOpen===true){
    add(control,'purchase_menu',{run:runId,transition:'MENU_OPENED'});
   }
  },
  rank(controls){
   return controls.map(control=>{const role=known(control);return role?{...control,learned_role:role}:control;}).sort((a,b)=>{
    const priority=c=>['purchase','antebet','purchase_menu'].includes(c.learned_role)?2:c.learned_role?1:0;
    return priority(b)-priority(a);
   });
  },
  partition(controls,context){
   const partition=filterThreeOaksControls(controls),keep=[...partition.keep],discarded=[];
   const continuation=context?.round_finished===false&&context.actions?.some(a=>a!=='spin'&&a!=='buy_spin');
   for(const control of partition.discarded){
    const role=known(control),feature=['purchase','antebet','purchase_menu','mixed'].includes(role),spin=control.semantic==='spin'||control.runtime_base_kind==='spin';
    if(feature||spin&&continuation)keep.push(control);
    else{discarded.push(control);add(control,'base',{binding:control.runtime_base_kind??control.semantic});}
   }
   // Reuse positive evidence; stored negative evidence alone never removes a control.
   return {keep:api.rank(keep),discarded};
  },
  export:()=>model,
  summary:()=>({protocol_examples:model.protocol.length,control_observations:model.controls.length,scope,trained_captures:model.captures.length,truncated:model.truncated})
 };
 return api;
}
export async function loadControlLearning(file){
 try{const text=await fs.readFile(file,'utf8');if(text.length>2*1024*1024)throw Error('CONTROL_LEARNING_TOO_LARGE');const model=JSON.parse(text);if(model.schema_version!==1)throw Error('CONTROL_LEARNING_VERSION');return merge(blank(),model);}
 catch(error){if(error.code==='ENOENT')return blank();throw error;}
}
const saves=new Map();
export async function saveControlLearning(file,profile){
 const previous=saves.get(file)||Promise.resolve();
 const next=previous.catch(()=>{}).then(async()=>{
  const combined=merge(await loadControlLearning(file),profile);
  await fs.mkdir(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';
  try{await fs.writeFile(temp,JSON.stringify(combined,null,2));await fs.rename(temp,file);}finally{await fs.rm(temp,{force:true});}
 });
 saves.set(file,next);try{await next;}finally{if(saves.get(file)===next)saves.delete(file);}
}
