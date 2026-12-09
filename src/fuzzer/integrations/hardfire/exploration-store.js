import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {assertDemoUrl} from '../../providers/pragmatic/session.js';
import {acquireExplorationLease} from './exploration-lease.js';

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const hash=text=>createHash('sha256').update(text).digest('hex');
export function importLegacyExploration(job,{gameUrl,maxDepth=8,completionMode='visual',retryPending=false}={}){
 const r=job.result||job;if(!Array.isArray(r.nodes)||!Array.isArray(r.pending))throw Error('LEGACY_RESULT_NOT_RECONSTRUCTIBLE');
 const queue=[],pending=[];
 for(const p of r.pending){const reconstructible=typeof p.state==='string'&&typeof p.action==='string'&&Array.isArray(p.route);
  if(reconstructible&&(['DEADLINE','ACTION_LIMIT'].includes(p.reason)||retryPending)){
   const {reason,error,evidence,blockers,...task}=p;queue.push({...task,id:randomUUID(),attempt:['DEADLINE','ACTION_LIMIT'].includes(p.reason)?p.attempt||0:0});
  }else pending.push(p);
 }
 const state={version:1,initialized:true,gameUrl:assertDemoUrl(gameUrl||job.gameUrl),generation:1,maxDepth,completionMode,queue,inFlight:null,nodes:r.nodes,edges:r.edges||[],pending,attemptHistory:r.attemptHistory||[],operationPlans:[],actions:r.actions||0,attempts:r.actions||0,legacyImported:true,legacyLimitation:'Only saved reconstructible pending routes were recovered'};
 return validate(state);
}
function validate(s){
 if(s?.version!==1||!Number.isSafeInteger(s.actions)||s.actions<0||!Number.isSafeInteger(s.generation)||s.generation<1||!Number.isSafeInteger(s.maxDepth)||s.maxDepth<1||s.maxDepth>10||!['visual','protocol'].includes(s.completionMode))throw Error('INVALID_CHECKPOINT');
 for(const k of ['queue','nodes','edges','pending','attemptHistory','operationPlans'])if(!Array.isArray(s[k]))throw Error('INVALID_CHECKPOINT');
 for(const t of [...s.queue,...(s.inFlight?[s.inFlight]:[])])if(typeof t.state!=='string'||typeof t.action!=='string'||!Array.isArray(t.route)||t.route.length>10||t.route.some(r=>typeof r.from!=='string'||typeof r.to!=='string'||typeof r.action!=='string'))throw Error('INVALID_CHECKPOINT_TASK');
 assertDemoUrl(s.gameUrl);return s;
}
async function readCheckpoint(file){
 const stat=await fs.stat(file);if(stat.size>32*1024*1024)throw Error('CHECKPOINT_TOO_LARGE');
 const envelope=JSON.parse(await fs.readFile(file,'utf8'));if(typeof envelope.data!=='string'||hash(envelope.data)!==envelope.sha256)throw Error('CHECKPOINT_CHECKSUM');
 return validate(JSON.parse(envelope.data));
}

/** A disk checkpoint is the authority; missing and damaged files are never an empty queue. */
export function createExplorationStore({artifactRoot,jobId}){
 if(!uuid.test(jobId||''))throw Error('INVALID_JOB_ID');
 const directory=path.join(path.resolve(artifactRoot),'state-explorer',jobId),file=path.join(directory,'checkpoint.json'),backup=path.join(directory,'checkpoint.previous.json'),lease=path.join(directory,'owner.json');
 const token=randomUUID();let owned=false;
 const assertOwner=async()=>{if(!owned)throw Error('NOT_OWNER');const owner=JSON.parse(await fs.readFile(lease,'utf8'));if(owner.token!==token)throw Error('NOT_OWNER');};
 return {directory,
  async acquire(){
   if(owned)throw Error('ALREADY_OWNED');await fs.mkdir(directory,{recursive:true});
   await acquireExplorationLease({lease,token});owned=true;
  },
  async release(){if(!owned)return;await assertOwner();await fs.unlink(lease);owned=false;},
  async load(){
   for(const candidate of [file,backup]){try{return await readCheckpoint(candidate);}catch(e){if(['EACCES','EPERM'].includes(e.code))throw e;}}
   throw Error('NO_VALID_CHECKPOINT');
  },
  async save(payload){
   await assertOwner();validate(payload);const data=JSON.stringify(payload),text=JSON.stringify({format:1,sha256:hash(data),data});
   const temp=file+'.'+token+'.tmp',previousTemp=backup+'.'+token+'.tmp';
   try{
    const handle=await fs.open(temp,'wx');try{await handle.writeFile(text);await handle.sync();}finally{await handle.close();}
    let valid=false;try{await readCheckpoint(file);valid=true;}catch(e){if(['EACCES','EPERM'].includes(e.code))throw e;}
    if(valid){await fs.copyFile(file,previousTemp);await fs.rename(previousTemp,backup);}
    await assertOwner();await fs.rename(temp,file);
   }finally{await fs.unlink(temp).catch(e=>{if(e.code!=='ENOENT')throw e;});await fs.unlink(previousTemp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
  }
 };
}
