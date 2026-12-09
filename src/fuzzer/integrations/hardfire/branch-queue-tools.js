import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createBranchQueue} from '../../providers/pragmatic/branch-queue.js';
import {assertDemoUrl} from '../../providers/pragmatic/session.js';
import {waitTransition} from '../../providers/pragmatic/state-explorer.js';
import {createStateExplorerAdapter} from './state-explorer.js';
import {consolidateHars} from './har-consolidation.js';

const wait=(a,b)=>waitTransition(a,b,{quietMs:2000,activeMs:20000,pollMs:400});
const validId=id=>{if(!/^[0-9a-f-]{36}$/i.test(id||''))throw Error('INVALID_JOB_ID');return id;};
const registries=new WeakMap();

export function registerQueueTools({register,z,text,controller,artifactDir,activeJobs,
 adapterFactory=createStateExplorerAdapter,transition=wait}){
 const root=path.join(artifactDir,'branch-queue');
 let roots=registries.get(controller);if(!roots){roots=new Map();registries.set(controller,roots);}
 let jobs=roots.get(root);if(!jobs){jobs=new Map();roots.set(root,jobs);}
 const artifact=id=>path.join(root,validId(id),'queue.json');
 const state=j=>({job_id:j.id,status:j.status,artifact:j.file,config:j.config,
  error:j.error||null,queue:j.queue?.summary()||null,gameHars:j.gameHars,harFragments:Object.fromEntries(j.fragments),source_report:j.sourceReport||null});
 const unlock=j=>{for(const lock of j.locks)activeJobs.delete(lock);};
 const save=(j,queue)=>{
  const payload=JSON.stringify({...state(j),...(queue?{queue}:{})},null,2);
  // Multiple trees may report together. Serialize atomic snapshots in call order.
  j.writes=j.writes.catch(()=>{}).then(async()=>{
   await fs.mkdir(j.dir,{recursive:true});await fs.writeFile(j.file+'.tmp',payload);await fs.rename(j.file+'.tmp',j.file);
  });return j.writes;
 };
 const get=id=>{const j=jobs.get(id);if(!j)throw Error('UNKNOWN_QUEUE_JOB');return j;};
 const finishHar=async(j,gameId)=>{
  const files=j.fragments.get(gameId)||[];if(!files.length)return;
  const dir=path.join(j.dir,gameId.replace(':','-'));await fs.mkdir(dir,{recursive:true});
  const merged=await consolidateHars(files,dir,{removeSources:false});j.gameHars[gameId]={path:merged,sources:files.length};
  j.fragments.delete(gameId);await save(j);
  for(const file of files)if(path.resolve(file).startsWith(path.resolve(j.dir)+path.sep))await fs.unlink(file).catch(()=>{});
 };
 const close=async j=>{
  clearTimeout(j.timer);j.status='CLOSING';await save(j);
  try{
   await j.queue.close();
   for(const gameId of j.fragments.keys())await finishHar(j,gameId);
   j.status='CLOSED';await save(j);unlock(j);
  }catch(error){j.status='CLEANUP_REQUIRED';j.error=String(error.message);await save(j);throw error;}
 };
 const idle=j=>{
  clearTimeout(j.timer);
  j.timer=setTimeout(()=>{if(j.busy){idle(j);return;}j.busy=true;
   void close(j).catch(()=>{}).finally(()=>{j.busy=false;});},1800000);j.timer.unref?.();
 };
 const dispatch=(j,operation,status='RUNNING')=>{
  if(j.busy)throw Error('QUEUE_JOB_BUSY');if(j.status==='CLOSED')throw Error('QUEUE_CLOSED');
  j.busy=true;j.status=status;clearTimeout(j.timer);
  j.pending=(async()=>{
   try{await operation();j.status='AWAITING_GPT';j.error=null;}
   catch(error){j.status='ERROR';j.error=String(error.message);}
   finally{
    try{if(j.cancelRequested)await close(j);else await save(j);}catch(error){j.status='CLEANUP_REQUIRED';j.error=String(error.message);}
    j.busy=false;if(j.status!=='CLOSED')idle(j);
   }
  })();return text({job_id:j.id,status,artifact:j.file});
 };
 async function start(args,restored=null){
  if(activeJobs.size)throw Error('Another Fuzzer job is active; queue needs exclusive shared capacity');
  const config={speed:args.speed??4,max_sessions:args.max_sessions??40,max_depth:args.max_depth??8,timeout_ms:args.timeout_ms??1800000};
  if(![1,2,4,8].includes(config.speed))throw Error('speed must be 1, 2, 4 or 8');
  const urls=args.game_urls.map(assertDemoUrl);
  if(!urls.length||urls.length>600)throw Error('Expected 1..600 DEMO games');
  const id=randomUUID(),dir=path.join(root,id),locks=[`queue:${id}:0`,`queue:${id}:1`];
  const j={id,dir,file:artifact(id),config,status:'INITIALIZING',busy:false,writes:Promise.resolve(),
   fragments:new Map(Object.entries(restored?.harFragments||{})),gameHars:{...(restored?.gameHars||{})},locks,sourceReport:restored?.job_id||null};
  for(const lock of locks)activeJobs.add(lock);jobs.set(id,j);
  j.queue=createBranchQueue({games:urls,restore:restored?.queue,maxSessions:config.max_sessions,maxDepth:config.max_depth,timeoutMs:config.timeout_ms,
   listTabs:()=>controller.tabs.list(),persist:queue=>save(j,queue),wait:transition,
   makeSession:async({gameId,gameUrl,sessionNumber,assertCanAct})=>{
    const gameDir=path.join(dir,gameId.replace(':','-'));
    const rememberHar=async record=>{if(!record?.path)return;const files=j.fragments.get(gameId)||[];if(!files.includes(record.path))files.push(record.path);j.fragments.set(gameId,files);await save(j);};
    const local=adapterFactory(controller,{gameUrl,artifactDir:path.join(gameDir,'session-'+sessionNumber),
     speed:config.speed,gameId,sessionNumber,consolidate:false,onHarSaved:rememberHar,assertCanAct});let cleaned=false;
    return {...local.adapter,tabId:local.currentTab,close:async()=>{
     const result=await local.cleanup();
     if(!cleaned&&result?.har)await rememberHar({path:result.har});
     cleaned=true;
    }};
   }});
  return dispatch(j,()=>j.queue.initialize(),'INITIALIZING');
 }
 const execute=async(args,fn)=>{
  const j=get(args.job_id);if(j.busy)throw Error('QUEUE_JOB_BUSY');if(j.status==='CLOSED')throw Error('QUEUE_CLOSED');
  j.busy=true;clearTimeout(j.timer);
  try{const result=await fn(j);await save(j);return text(result);}
  finally{
   try{if(j.cancelRequested&&j.status!=='CLOSED')await close(j);}
   finally{j.busy=false;if(j.status!=='CLOSED')idle(j);}
  }
 };
 register('pragmatic_queue_start','Prepare a GPT-directed DEMO catalog: two active games sharing four total tabs. No clicks until GPT selects observed branches. Returns job_id immediately.',
  {game_urls:z.array(z.string().url()).min(1).max(600),speed:z.number().int().min(1).max(8).default(4),
   max_sessions:z.number().int().min(4).max(100).default(40),max_depth:z.number().int().min(1).max(12).default(8),
   timeout_ms:z.number().int().min(10000).max(7200000).default(1800000)},false,args=>start(args));
 register('pragmatic_queue_result','Read current or persisted queue report without repeating actions.',{job_id:z.string().uuid()},true,async args=>{
  const j=jobs.get(args.job_id);if(j)return text({...state(j),status:j.busy&&j.status!=='CANCELLING'?'RUNNING':j.status});
  const saved=JSON.parse(await fs.readFile(artifact(args.job_id),'utf8'));return text({...saved,recovered_report:true});
 });
 register('pragmatic_queue_recover','Recover unstarted menu paths from a saved queue. Lost live bonuses become interrupted, never repurchased automatically.',{job_id:z.string().uuid()},false,async args=>{
  if(jobs.has(args.job_id))throw Error('QUEUE_ALREADY_REGISTERED');
  const saved=JSON.parse(await fs.readFile(artifact(args.job_id),'utf8'));
  if(saved.status==='CLOSED'||saved.queue?.status==='CLOSED')throw Error('QUEUE_WAS_CANCELLED');
  return start({...saved.config,game_urls:saved.queue.games.map(g=>g.url)},saved);
 });
 register('pragmatic_queue_approve','Queue only GPT-selected observed controls. Repeated selection never duplicates a branch.',
  {job_id:z.string().uuid(),game_id:z.string(),node_id:z.string(),control_keys:z.array(z.string()).min(1).max(40)},false,
  args=>execute(args,j=>j.queue.approve(args.game_id,args.node_id,args.control_keys)));
 register('pragmatic_queue_run','Dispatch one fair bounded round of approved branches; poll result, never repeat to poll.',{job_id:z.string().uuid()},false,
  args=>dispatch(get(args.job_id),()=>get(args.job_id).queue.tick()));
 register('pragmatic_queue_fork','Queue fresh independent DEMO attempts for selected currently observed bonus picker alternatives. GPT must re-observe each attempt; random state is never cloned.',
  {job_id:z.string().uuid(),game_id:z.string(),branch_id:z.string(),token:z.string(),action_ids:z.array(z.string()).min(1).max(40)},false,
  args=>execute(args,j=>j.queue.fork(args.game_id,args.branch_id,{token:args.token,actionIds:args.action_ids})));
 register('pragmatic_queue_observe','Observe one live branch; optionally wait up to 30 real seconds without clicking until a choice or terminal state.',
  {job_id:z.string().uuid(),game_id:z.string(),branch_id:z.string(),wait_ms:z.number().int().min(0).max(30000).default(0)},true,
  args=>execute(args,j=>j.queue.observe(args.game_id,args.branch_id,{waitMs:args.wait_ms??0})));
 register('pragmatic_queue_act','Execute exactly one current GPT-selected live action using its observation token.',
  {job_id:z.string().uuid(),game_id:z.string(),branch_id:z.string(),token:z.string(),action_id:z.string(),reason:z.string().max(256).optional()},false,
  args=>execute(args,j=>j.queue.act(args.game_id,args.branch_id,{token:args.token,action_id:args.action_id,reason:args.reason})));
 register('pragmatic_queue_release','Save evidence and release one live branch, preserving incomplete status when not verified.',
  {job_id:z.string().uuid(),game_id:z.string(),branch_id:z.string(),reason:z.string().max(256).optional()},false,
  args=>execute(args,j=>j.queue.release(args.game_id,args.branch_id,args.reason||'GPT_RELEASE')));
 register('pragmatic_queue_finish','Finish a game after releasing live branches; optionally discard queued paths as untested. Consolidates its automatic HAR.',
  {job_id:z.string().uuid(),game_id:z.string(),discard_pending:z.boolean().default(false)},false,
  args=>execute(args,async j=>{await j.queue.finish(args.game_id,{discardPending:args.discard_pending??false});await finishHar(j,args.game_id);return state(j);}));
 register('pragmatic_queue_close','Cancel pending work, save evidence and close owned sessions. An in-flight action may already have occurred.',{job_id:z.string().uuid()},false,async args=>{
  const j=get(args.job_id);
  if(j.busy){j.cancelRequested=true;j.queue.requestCancel();j.status='CANCELLING';await save(j);return text(state(j));}
  return execute(args,async()=>{await close(j);return state(j);});
 });
}
