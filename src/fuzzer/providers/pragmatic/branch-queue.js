import {createForkTree} from './forked-tree.js';
import {assertDemoUrl} from './session.js';

/** One queue owns the global capacity. No queued task ever owns a browser. */
export function createBranchQueue({games=[],makeSession,listTabs,persist=async()=>{},wait,
 maxTabs=4,maxGames=2,maxSessions=40,maxDepth=8,timeoutMs=1800000,restore=null}={}){
 if(maxTabs!==4||maxGames!==2)throw Error('Queue requires four tabs and two active games');
 if(typeof makeSession!=='function'||typeof listTabs!=='function'||typeof wait!=='function')throw Error('Queue adapters required');
 if(restore&&restore.schema!=='fuzzer/branch-queue/v1')throw Error('INVALID_QUEUE_REPORT');
 const source=restore?.games||games.map((url,i)=>({id:'game:'+i,url:assertDemoUrl(url),status:'QUEUED'}));
 if(!source.length||source.length>1000)throw Error('Expected 1..1000 games');
 const jobs=source.map(g=>({...g,url:assertDemoUrl(g.url),tree:null,
  status:['FINISHED','CLOSED'].includes(g.status)?g.status:g.graph?'AWAITING_APPROVAL':'QUEUED',
  interruptedBranches:[...(g.interruptedBranches||[]),...(g.graph?.liveBranches||[]).map(b=>({...b,status:'INTERRUPTED_NO_REPLAY'}))]}));
 const leases=new Set();let busy=false,closed=false,initialized=false,cancelRequested=false,cursor=restore?.cursor||0,peak=0;
 const deadline=Date.now()+timeoutMs;
 const summary=()=>({schema:'fuzzer/branch-queue/v1',status:closed?'CLOSED':busy?'RUNNING':'AWAITING_GPT',
  maxTabs,maxGames,usedTabs:leases.size,peakTabs:peak,cursor,deadline,cancelRequested,
  games:jobs.map(({tree,graph,...g})=>({...g,graph:tree?.summary()||graph||null}))});
 const save=()=>persist(summary());
 const find=id=>{const g=jobs.find(g=>g.id===id);if(!g?.tree)throw Error('GAME_NOT_ACTIVE');return g;};
 async function inventory(){
  const tabs=await listTabs();
  if(!Array.isArray(tabs)||tabs.some(t=>!t||!Number.isInteger(t.id)||!['game','internal','import','mcp'].includes(t.type)))throw Error('TAB_INVENTORY_UNAVAILABLE');
  const owned=new Set([...leases].map(l=>l.tabId()).filter(Number.isInteger));
  const foreign=tabs.filter(t=>t.type==='game'&&t.url!=='about:blank'&&!owned.has(t.id)).length;
  return Math.max(0,maxTabs-foreign-leases.size);
 }
 async function guarded(fn,{allowClosed=false}={}){
  if((closed||cancelRequested)&&!allowClosed)throw Error('QUEUE_CLOSED');if(busy)throw Error('QUEUE_BUSY');
  busy=true;try{return await fn();}finally{busy=false;await save();}
 }
 function treeFor(g,restored=null){
  return createForkTree({maxParallel:maxTabs,maxSessions,maxDepth,deadline,restore:restored,wait,isCancelled:()=>cancelRequested,
   onProgress:save,makeSession:async number=>{
    if(!await inventory())throw Error('NO_TAB_CAPACITY');
    // The coordinator preallocates at most four tasks per round; reserve before opening.
    const lease={tabId:()=>null};leases.add(lease);peak=Math.max(peak,leases.size);
    let session;
    const assertCanAct=()=>{if(cancelRequested||Date.now()>=deadline)throw Error('CANCELLED_OR_DEADLINE_BEFORE_ACTION');};
    try{session=await makeSession({gameId:g.id,gameUrl:g.url,sessionNumber:number,assertCanAct});}
    catch(error){leases.delete(lease);throw error;}
    lease.tabId=()=>typeof session.tabId==='function'?session.tabId():null;
    return {...session,close:async()=>{
     // Save graph before closing; a failed close retains the lease for retry.
     await save();await session.close();leases.delete(lease);await save();
    }};
   }});
 }
 async function admit(){
  let active=jobs.filter(g=>g.tree&&!['FINISHED','CLOSED'].includes(g.status)).length;
  for(const g of jobs){
   if(active>=maxGames||cancelRequested)break;if(g.status!=='QUEUED')continue;
   if(!await inventory())break;
   g.status='INITIALIZING';g.tree=treeFor(g);await save();
   try{await g.tree.initialize();g.status='AWAITING_APPROVAL';active++;}
   catch(error){g.status='ERROR';g.error=String(error.message);active++;}
   await save();
  }
 }
 async function initialize(){return guarded(async()=>{
  if(initialized)throw Error('QUEUE_ALREADY_INITIALIZED');await inventory();
  for(const g of jobs)if(g.graph&&!['FINISHED','CLOSED'].includes(g.status)){
   g.tree=treeFor(g,g.graph);g.status='AWAITING_APPROVAL';
  }
  initialized=true;await save();await admit();return summary();
 });}
 async function tick(){return guarded(async()=>{
  if(!initialized)throw Error('QUEUE_NOT_INITIALIZED');
  if(Date.now()>=deadline)throw Error('QUEUE_DEADLINE');
  // This durable boundary precedes any admission or browser action.
  await save();await admit();
  const free=await inventory(),allocation=new Map();
  for(let n=0;n<free;n++){
   let selected=null;
   for(let i=0;i<jobs.length;i++){
    const index=(cursor+i)%jobs.length,g=jobs[index],s=g.tree?.summary();
    if(g.status==='AWAITING_APPROVAL'&&s.queued>(allocation.get(g)||0)){
     selected=g;cursor=(index+1)%jobs.length;break;
    }
   }
   if(!selected)break;allocation.set(selected,(allocation.get(selected)||0)+1);
  }
  const results=await Promise.allSettled([...allocation].map(async([g,maxTasks])=>{
   g.status='RUNNING';await save();
   try{await g.tree.run({maxTasks});g.status='AWAITING_APPROVAL';}
   catch(error){g.status='ERROR';g.error=String(error.message);throw error;}
  }));
  const failed=results.find(r=>r.status==='rejected');if(failed)throw failed.reason;
  return summary();
 });}
 const approve=(gameId,nodeId,keys)=>guarded(async()=>{const g=find(gameId);g.tree.approve(nodeId,keys);await save();return summary();});
 const fork=(gameId,branchId,decision)=>guarded(async()=>{const result=find(gameId).tree.forkLive(branchId,decision);await save();return result;});
 const observe=(gameId,branchId,options)=>guarded(()=>find(gameId).tree.observeLive(branchId,options));
 const act=(gameId,branchId,decision)=>guarded(async()=>{await save();return find(gameId).tree.actLive(branchId,decision);});
 const release=(gameId,branchId,reason)=>guarded(()=>find(gameId).tree.closeLive(branchId,{reason}));
 const finish=(gameId,{discardPending=false}={})=>guarded(async()=>{
  const g=find(gameId),s=g.tree.summary();
  if(s.liveBranches.length||s.cleanupPending)throw Error('LIVE_BRANCHES_REQUIRE_RELEASE');
  if(s.queued&&!discardPending)throw Error('PENDING_BRANCHES');
  await save();await g.tree.shutdown();g.status='FINISHED';await save();return summary();
 });
 const close=()=>guarded(async()=>{
  // Cancellation is durable before shutdown; cleanup may be retried on failure.
  closed=true;await save();
  for(const g of jobs)if(g.tree&&g.status!=='FINISHED'){
   await g.tree.shutdown();g.status='CLOSED';
  }
  await save();return summary();
 },{allowClosed:true});
 const requestCancel=()=>{cancelRequested=true;};
 return {initialize,tick,approve,fork,observe,act,release,finish,close,summary,requestCancel};
}
