import fs from 'node:fs/promises';import path from 'node:path';import {createHash} from 'node:crypto';import {exploreStates} from '../../providers/pragmatic/state-explorer.js';import {createNolimitSession} from './nolimit-session.js';import {assertNolimitDemoUrl,familySignature} from '../../providers/nolimit-city/protocol.js';
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0,20);
export async function runNolimitExplorer(controller,{gameUrl,artifactDir,maxActions=12,maxDepth=4,timeoutMs=180000,onProgress,onRetainSession,resumeState,sessionFactory=createNolimitSession,waitOptions={}}={}){
 assertNolimitDemoUrl(gameUrl);await fs.mkdir(artifactDir,{recursive:true});const deadline=Date.now()+timeoutMs,artifacts=[],observations=[];if(resumeState){try{const previous=JSON.parse(await fs.readFile(path.join(artifactDir,'observations.json'),'utf8'));observations.push(...previous.observations);artifacts.push(...previous.artifacts);}catch(e){if(e.code!=='ENOENT')throw e;}}let session;
 const close=async()=>{if(!session)return;try{await session.close();}catch(error){error.retainedSession=session;error.retainedTabId=session.tabId;throw error;}artifacts.push(...(session.hars??(session.har?[session.har]:[])));session=null;};
 const adapter={now:()=>Date.now(),sleep:ms=>new Promise(r=>setTimeout(r,ms)),reset:async()=>{if(Date.now()>=deadline)throw Error('DEADLINE');if(session?.reset){await session.reset(Math.min(deadline,Date.now()+45000));return;}await close();session=await sessionFactory(controller,{gameUrl,artifactDir,deadline:Math.min(deadline,Date.now()+45000)});},snapshot:async()=>{
 const raw=await session.scan(),protocol=session.protocol(),latest=protocol.exchanges.at(-1),family=familySignature(latest?.response),controls=raw.controls.filter(c=>!c.role),allControls=raw.controls;
 const signature={controls:controls.map(c=>({key:c.key})),family};const key=hash(signature);
 const obs={key,controls,allControls,protocol,family,traffic:protocol.exchanges.length,evidence:{provider:'nolimit_city',tab_id:session.tabId,source:'LIVE_PIXI_AND_MATCHED_WEBSOCKET',certified:false}};
 if(!observations.some(o=>o.key===key&&o.traffic===obs.traffic))observations.push({key,family,traffic:obs.traffic,controls:controls.map(c=>({key:c.key,labels:c.labels,handlers:c.handlers,rect:c.rect})),warnings:protocol.warnings});return obs;
 },click:async control=>session.click(control),operationStarted:(before,after)=>after.protocol.exchanges.some(x=>x.sequence>before.traffic&&['normalBet','featureBet'].includes(x.request?.type)),
 finishOperation:async(before,after,{choicePlan=[],maxChoiceDepth=maxDepth}={})=>{
 const root=after.protocol.exchanges.find(x=>x.sequence>before.traffic&&['normalBet','featureBet'].includes(x.request?.type)),decisions=[],visited=new Set();let current=after,lastTraffic=Date.now(),traffic=after.traffic;const end=Math.min(deadline,Date.now()+60000);
 while(Date.now()<end){const last=current.protocol.exchanges.at(-1),answer=last?.response,g=answer?.game??{},pending=answer?.features??{};if(answer?.error)return {ok:false,kind:'feature',reason:'SERVER_REJECTED_OPERATION',decisions,snapshot:current};
 // Evidence only: completion still requires the executor monetary ledger. Never return ok from UI exhaustion.
 if(g.nextMode==='NORMAL'&&answer.remainingFreeSpins===0&&g.freespinsLeft===0&&!pending.active&&g.pendingWin!==true){return {ok:false,kind:root.request.type==='featureBet'?'feature':'spin',reason:'OBSERVED_BASE_REQUIRES_LEDGER_VALIDATION',decisions,submission:{request:root.request},snapshot:current,server_return_observed:true};}
 if(current.traffic!==traffic){traffic=current.traffic;lastTraffic=Date.now();}
 if(Date.now()-lastTraffic>=(waitOptions.quietMs??2000)){
 const choices=current.controls.filter(c=>!before.controls.some(rootControl=>rootControl.key===c.key)&&!visited.has(current.key+'|'+c.key));if(choices.length&&decisions.length>=maxChoiceDepth)return {ok:false,kind:'feature',reason:'CHOICE_DEPTH_LIMIT',decisions,snapshot:current};const wanted=choicePlan[decisions.length],choice=wanted?choices.find(c=>c.key===wanted):choices[0];
 if(choice){visited.add(current.key+'|'+choice.key);decisions.push({selected:choice.key,options:choices.map(c=>({key:c.key}))});await session.click(choice);lastTraffic=Date.now();}
 else if(Date.now()-lastTraffic>5000)return {ok:false,kind:'feature',reason:'NO_OBSERVED_CONTINUATION_CONTROL',decisions,snapshot:current};
 }
 await adapter.sleep(waitOptions.pollMs??400);current=await adapter.snapshot();
 }
 return {ok:false,kind:'feature',reason:'OPERATION_EVIDENCE_LIMIT',decisions,snapshot:current};
 }};
 let result;try{result=await exploreStates(adapter,{maxActions,maxDepth,maxRetries:0,deadline,onProgress,resumeState,onCheckpoint:async state=>{const temp=path.join(artifactDir,'checkpoint.tmp');await fs.writeFile(temp,JSON.stringify(state));await fs.rename(temp,path.join(artifactDir,'checkpoint.json'));},wait:async(a,before)=>{let now=before;const until=Math.min(deadline,Date.now()+(waitOptions.transitionMs??5000));while(Date.now()<until){await a.sleep(400);now=await a.snapshot();if(a.operationStarted(before,now))return {snapshot:now,reason:'OPERATION_STARTED'};if(now.key!==before.key)return {snapshot:now,reason:'STATE_CHANGED'};}return {snapshot:now,reason:'QUIET_TIMEOUT'};}});return {provider:'nolimit_city',...result,observations,artifacts,completeGame:false,okCertified:false};}
 catch(error){if(error.waitingUser&&error.session===session)session=null;throw error;}
 finally{if(session&&result?.status==='PARTIAL'&&onRetainSession){try{await session.save();await onRetainSession(session);}catch(error){error.retainedSession=session;error.retainedTabId=session.tabId;session=null;throw error;}artifacts.push(...(session.hars??[]));session=null;}await close();await fs.writeFile(path.join(artifactDir,'observations.json'),JSON.stringify({provider:'nolimit_city',gameUrl,observations,artifacts,completeGame:false,okCertified:false},null,2));}
}
