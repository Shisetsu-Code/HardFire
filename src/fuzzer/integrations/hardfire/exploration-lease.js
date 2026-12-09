import {spawn} from 'node:child_process';import {fileURLToPath} from 'node:url';
/** Kernel-owned exclusion is abandoned automatically if the helper is interrupted. */
export function acquireExplorationLease({lease,token,pid=process.pid}){
 return new Promise((resolve,reject)=>{
  const windows=process.platform==='win32',script=fileURLToPath(new URL(windows?'./exploration-lease.ps1':'./exploration-lease.py',import.meta.url));
  const child=spawn(windows?'powershell.exe':'python3',windows?['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script]:[script],{windowsHide:true,stdio:['pipe','pipe','pipe']});let output='',settled=false;
  const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve();};
  const timer=setTimeout(()=>{child.kill();finish(Error('OWNER_LOCK_TIMEOUT'));},8000);
  child.on('error',e=>finish(e));child.stdin.on('error',e=>finish(e));child.stderr.on('data',()=>{});
  child.stdout.on('data',data=>{output+=data.toString();if(output.length>8192){child.kill();finish(Error('OWNER_LOCK_INVALID_RESPONSE'));}});
  child.on('exit',()=>{if(settled)return;try{const result=JSON.parse(output);finish(result.ok?null:Error(result.error||'OWNER_LOCK_FAILED'));}catch{finish(Error('OWNER_LOCK_INVALID_RESPONSE'));}});
  child.stdin.end(JSON.stringify({lease,token,pid}));
 });
}
