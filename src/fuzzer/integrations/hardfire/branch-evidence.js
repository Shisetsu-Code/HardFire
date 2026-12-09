import fs from 'node:fs/promises';
import path from 'node:path';
import {sanitizeTransportUrl,sanitizeTransportText} from '../../lib/parser-common.js';

export function summarizeBranchEntries(entries,{gameId,sessionNumber}={}){
 return entries.map((entry,index)=>{
  const request=entry.request||{},content=entry.response?.content;
  const url=sanitizeTransportUrl(request.url);let endpoint=null;
  try{endpoint=new URL(url).pathname;}catch{}
  let body=null,bodyUnavailable='NOT_CAPTURED';
  if(typeof content?.text==='string'){
   if(content.encoding==='base64'&&!/json|text|javascript|xml|x-www-form-urlencoded/i.test(content.mimeType||''))bodyUnavailable='BINARY_BODY';
   else{body=sanitizeTransportText(content.encoding==='base64'?Buffer.from(content.text,'base64').toString('utf8'):content.text,128000);bodyUnavailable=null;}
  }
  return {gameId,sessionNumber,requestId:`${gameId}:${sessionNumber}:${index}`,index,
   at:entry.startedDateTime||null,method:request.method||null,url,endpoint,
   payload:sanitizeTransportText(request.postData?.text),status:entry.response?.status||0,
   body,bodyUnavailable,redaction:'Credential fields redacted; headers and cookies omitted',
   bodyTruncated:body!==null&&body.length>128000};
 });
}

export function createBranchEvidence({artifactDir,gameId='single',sessionNumber=1}){
 const file=path.join(artifactDir,'traffic.json'),actions=[],records=new Map();let currentAction=null;
 const markAction=(kind,key=null)=>{
  currentAction={id:`${gameId}:${sessionNumber}:action:${actions.length}`,kind,key,at:new Date().toISOString()};
  actions.push(currentAction);return currentAction;
 };
 async function capture(entries){
  for(const entry of summarizeBranchEntries(entries,{gameId,sessionNumber})){
   const previous=records.get(entry.requestId);
   const started=Date.parse(entry.at),timed=Number.isFinite(started)?[...actions].reverse().find(a=>Date.parse(a.at)<=started)||null:currentAction;
   records.set(entry.requestId,{...entry,action:previous?previous.action:timed,
    correlation:Number.isFinite(started)?'LATEST_ACTION_BEFORE_REQUEST_TIME':'OBSERVED_AFTER_CAPTURE_BOUNDARY_NOT_PROVEN_CAUSAL'});
  }
  await fs.mkdir(artifactDir,{recursive:true});
  await fs.writeFile(file+'.tmp',JSON.stringify({gameId,sessionNumber,actions,entries:[...records.values()]},null,2));
  await fs.rename(file+'.tmp',file);
  return {path:file,requests:records.size,lastAction:currentAction};
 }
 const beginAction=async(kind,key,entries)=>{await capture(entries);markAction(kind,key);return capture([]);};
 return {capture,markAction,beginAction,path:file};
}
