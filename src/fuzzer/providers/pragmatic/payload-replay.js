import {sanitizeTransportText,sanitizeTransportUrl} from '../../lib/parser-common.js';
import {parseProtocolMoney} from './wager-evidence.js';
const transportKeys=new Set(['mgckey','index','counter','repeat']);
const replayActions=new Set(['doSpin','doBonus','doCollect','doGamble']);
const telemetryActions=new Set(['doInit','doGameLogs','doBalance','getBalance','doSettings','doPrefs']);
const content=e=>e?.response?.content?.encoding==='base64'?Buffer.from(e.response.content.text||'','base64').toString():e?.response?.content?.text||'';
const demoEndpoint=value=>{try{const u=new URL(value);return u.protocol==='https:'&&(u.hostname==='demogamesfree.pragmaticplay.net'||u.hostname.endsWith('.demogamesfree.pragmaticplay.net'))&&/\/hub-demo\/.*\/gameService$/.test(u.pathname)&&!u.username&&!u.password;}catch{return false;}};
const canonical=value=>{const u=new URL(value);return u.origin+u.pathname;};
const protocol=entries=>entries.filter(e=>demoEndpoint(e.request?.url)&&new URLSearchParams(e.request?.postData?.text||'').has('action'));
export function submissionForOperation(entries,beforeSequence){
 const e=protocol(entries).filter(e=>new URLSearchParams(e.request.postData.text).get('action')==='doSpin')[beforeSequence];
 if(!e)return null;const payload=Object.fromEntries(new URLSearchParams(sanitizeTransportText(e.request.postData.text)));
 return {kind:payload.pur!==undefined&&Number(payload.pur)>=0?'purchase':'spin',endpoint:sanitizeTransportUrl(e.request.url),payload,status:e.response?.status||0,complete:e.response?.status===200&&!!content(e)};
}
export function finalResponseFromEntries(entries){
 const e=protocol(entries).at(-1);if(!e)return null;
 return {endpoint:sanitizeTransportUrl(e.request.url),status:e.response?.status||0,request:Object.fromEntries(new URLSearchParams(sanitizeTransportText(e.request.postData.text))),body:sanitizeTransportText(content(e)),understood:false};
}
export function preparePayloadReplay(submission,entries){
 if(!demoEndpoint(submission?.endpoint)||!replayActions.has(submission.payload?.action))return {ok:false,reason:'REPLAY_PAYLOAD_UNSUPPORTED'};
 const fresh=protocol(entries),seed=fresh.findLast(e=>new URLSearchParams(e.request.postData.text).has('mgckey'));
 if(!seed)return {ok:false,reason:'REPLAY_SESSION_NOT_READY'};
 if(!fresh.some(e=>new URLSearchParams(e.request.postData.text).get('action')==='doInit'&&e.response?.status===200&&parseProtocolMoney(new URLSearchParams(content(e)).get('balance'))!==null))return {ok:false,reason:'REPLAY_SESSION_NOT_READY'};
 const session=new URLSearchParams(seed.request.postData.text),credential=session.get('mgckey');
 if(!credential||credential==='[redacted]')return {ok:false,reason:'REPLAY_SESSION_NOT_READY'};
 if(session.get('symbol')!==submission.payload.symbol||canonical(seed.request.url)!==canonical(submission.endpoint))return {ok:false,reason:'REPLAY_SESSION_MISMATCH'};
 const indices=[],counters=[];
 for(const e of fresh){const q=new URLSearchParams(e.request.postData.text),r=new URLSearchParams(content(e));
  for(const fields of [q,r])if(fields.has('index')&&/^\d+$/.test(fields.get('index')))indices.push(Number(fields.get('index')));
  if(q.has('counter')&&/^\d+$/.test(q.get('counter')))counters.push(Number(q.get('counter'))+2);
  if(r.has('counter')&&/^\d+$/.test(r.get('counter')))counters.push(Number(r.get('counter'))+1);
 }
 if(!indices.length||!counters.length)return {ok:false,reason:'REPLAY_SESSION_NOT_READY'};
 const payload=new URLSearchParams();for(const [k,v]of Object.entries(submission.payload))if(!transportKeys.has(k)){
  if(String(v).includes('[redacted]'))return {ok:false,reason:'REPLAY_PAYLOAD_INCOMPLETE'};payload.set(k,String(v));
 }
 payload.set('index',String(Math.max(...indices)+1));payload.set('counter',String(Math.max(...counters)));payload.set('repeat','0');payload.set('mgckey',credential);
 return {ok:true,endpoint:seed.request.url,body:payload.toString()};
}
export function assessPayloadReplay(reply,prepared){
 const evidence={status:reply.status,endpoint:sanitizeTransportUrl(prepared.endpoint),payload:Object.fromEntries(new URLSearchParams(sanitizeTransportText(prepared.body))),response:sanitizeTransportText(reply.body||''),physicalControlsUsed:0,finalResponseUnderstood:false,normalSpinVerified:false};
 if(reply.status!==200)return {...evidence,ok:false,reason:'PAYLOAD_REPLAY_SERVER_REJECTED'};
 const fields=new URLSearchParams(reply.body||''),request=new URLSearchParams(prepared.body);
 for(const [k,v]of fields)if(/^(?:error|err|error_?code|error_?message|error_?description)$/i.test(k)&&!['','0','false','none'].includes(v.toLowerCase()))return {...evidence,ok:false,reason:'PAYLOAD_REPLAY_SERVER_REJECTED'};
 if(fields.get('index')!==request.get('index')||Number(fields.get('counter'))!==Number(request.get('counter'))+1||!fields.has('balance')||parseProtocolMoney(fields.get('balance'))===null)return {...evidence,ok:false,reason:'PAYLOAD_REPLAY_RESPONSE_UNVERIFIED'};
 return {...evidence,ok:true,reason:'PAYLOAD_REPLAY_ACCEPTED',acceptedRequest:true};
}
export function canReplayUnclosedOperation(operation,choicePlan=[]){
 const eligible=['OPERATION_TIMEOUT','NORMAL_SPIN_CONTROL_UNAVAILABLE','END_OF_ROUND_CLICK_FAILED','VISUAL_FRAME_UNAVAILABLE'];
 return !operation.ok&&eligible.includes(operation.reason)&&!(operation.diagnostic?.visibleChoices?.length||operation.diagnostic?.unresolvedControls?.length)&&operation.submission?.payload?.action==='doSpin'&&demoEndpoint(operation.submission.endpoint)&&choicePlan.every((key,i)=>operation.decisions?.[i]?.selected===key);
}
export function shouldReplayOperation(operation){return operation?.submission?.payload?.action==='doSpin'&&demoEndpoint(operation.submission.endpoint);}
function responseContext(body){
 const fields=new URLSearchParams(body),nextAction=fields.get('na');
 const activeCounter=String(fields.get('rs_c')??'').split(',').some(v=>v.trim()!==''&&Number.isFinite(Number(v))&&Number(v)>=0);
 const context={nextAction,continuation:nextAction==='s'&&(fields.has('fs')||activeCounter||fields.has('rs')&&!fields.has('rs_t'))};
 if(nextAction==='b')for(const key of ['bgid','bgt'])if(fields.has(key))context[key]=fields.get(key);
 return context;
}
export function sequenceForOperation(entries,beforeSequence){
 const source=protocol(entries),start=source.indexOf(source.filter(e=>new URLSearchParams(e.request.postData.text).get('action')==='doSpin')[beforeSequence]);
 if(start<0)return [];
 const steps=[];let previous=source.slice(0,start).findLast(e=>!telemetryActions.has(new URLSearchParams(e.request.postData.text).get('action'))||new URLSearchParams(e.request.postData.text).get('action')==='doInit');
 for(const e of source.slice(start)){
  const payload=Object.fromEntries(new URLSearchParams(sanitizeTransportText(e.request.postData.text)));
  if(telemetryActions.has(payload.action))continue;
  steps.push({endpoint:sanitizeTransportUrl(e.request.url),payload,expectedBefore:previous&&content(previous)?responseContext(content(previous)):undefined,expectedAfter:content(e)?responseContext(content(e)):undefined});previous=e;
 }
 return steps;
}
const sameContext=(a,b)=>!b||a?.nextAction===b.nextAction&&a?.continuation===b.continuation&&['bgid','bgt'].every(k=>b[k]===undefined||a?.[k]===b[k]);
const businessKey=step=>JSON.stringify(Object.entries(step.payload).filter(([k])=>!transportKeys.has(k)).sort(([a],[b])=>a.localeCompare(b)));
/** Replay observed requests; automatic free spins may vary in count, choices stay ordered. */
export async function replayPayloadSequence(sequence,{entries,send,deadline=Infinity,maxRequests=512,now=Date.now}={}){
 const steps=[],base={physicalControlsUsed:0,finalResponseUnderstood:false,normalSpinVerified:false,steps,recordedRequests:sequence.length};
 const failure=(reason,extra={})=>({...base,ok:false,reason,...extra});
 if(!sequence.length||sequence[0].payload?.action!=='doSpin')return failure('REPLAY_PAYLOAD_UNSUPPORTED');
 const first=sequence[0];
 if(sequence.some(s=>!demoEndpoint(s.endpoint)||canonical(s.endpoint)!==canonical(first.endpoint)||s.payload.symbol!==first.payload.symbol||!replayActions.has(s.payload.action)))return failure('REPLAY_PAYLOAD_UNSUPPORTED');
 const groups=[];
 for(const s of sequence){const repeated=s.payload.action==='doSpin'&&s.expectedBefore?.continuation===true&&!(s.payload.pur!==undefined&&Number(s.payload.pur)>=0),last=groups.at(-1);
  if(repeated&&last?.repeated&&businessKey(last.first)===businessKey(s))last.last=s;
  else groups.push({first:s,last:s,repeated});
 }
 const history=[...entries];let current=responseContext(content(protocol(history).findLast(e=>new URLSearchParams(e.request.postData.text).get('action')==='doInit')));
 for(const group of groups){
  if(!sameContext(current,group.first.expectedBefore))return failure('PAYLOAD_REPLAY_PATH_DIVERGED',{expected:group.first.expectedBefore,observed:current});
  for(;;){
   if(now()>=deadline-1000)return failure('PAYLOAD_REPLAY_DEFERRED',{deferred:true});
   if(steps.length>=maxRequests)return failure('PAYLOAD_REPLAY_REQUEST_LIMIT');
   const prepared=preparePayloadReplay(group.first,history);if(!prepared.ok)return failure(prepared.reason);
   let reply;try{reply=await send({...prepared,timeoutMs:Math.min(15000,deadline-now())});}catch(error){return failure('PAYLOAD_REPLAY_TRANSPORT_FAILED',{error:String(error.message).slice(0,200)});}
   const assessed=assessPayloadReplay(reply,prepared);steps.push(assessed);if(!assessed.ok)return failure(assessed.reason);
   history.push({request:{url:prepared.endpoint,postData:{text:prepared.body}},response:{status:reply.status,content:{text:reply.body}}});current=responseContext(reply.body);
   if(sameContext(current,group.last.expectedAfter))break;
   if(!group.repeated||current.nextAction!=='s'||!current.continuation)return failure('PAYLOAD_REPLAY_PATH_DIVERGED',{expected:group.last.expectedAfter,observed:current});
  }
 }
 return {...base,ok:true,acceptedRequest:true,reason:'PAYLOAD_REPLAY_ACCEPTED',finalContext:current,requestsSent:steps.length};
}
/** Runs in the isolated DEMO frame. Does not call game handlers or touch UI. */
export async function postReplayRequest({endpoint,body,timeoutMs}){
 const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),timeoutMs);
 try{const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body,credentials:'include',cache:'no-store',signal:abort.signal});return {status:response.status,body:await response.text()};}
 finally{clearTimeout(timer);}
}
