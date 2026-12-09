'use strict';
const independentReads=new Set(['hardfire_status','hardfire_tabs']);
const readOnly=new Set([...independentReads,'hardfire_screenshot','hardfire_screenshots','hardfire_snapshot','hardfire_find','hardfire_inspect_ref','hardfire_network_events','hardfire_wait_for','hardfire_wait']);
const globalTools=new Set(['hardfire_browser','hardfire_launch','hardfire_tab_new','hardfire_tab_activate','hardfire_tab_close','hardfire_session_renew','hardfire_cookies_clear']);
function scope(command){
 if(independentReads.has(command.action))return [];
 if(globalTools.has(command.action))return null;
 const args=command.args||{};
 if(command.action==='hardfire_screenshots')return Array.isArray(args.tab_ids)&&args.tab_ids.length?args.tab_ids:null;
 if(command.action==='hardfire_sequence'){
  const ids=(args.steps||[]).map(step=>step.args?.tab_id??args.tab_id);
  return ids.length&&ids.every(id=>Number.isInteger(id)&&id>0)?[...new Set(ids)]:null;
 }
 return Number.isInteger(args.tab_id)&&args.tab_id>0?[args.tab_id]:null;
}
function createCommandScheduler({run,timeout=()=>30000,maxQueued=64}){
 let barrier=Promise.resolve(),globalQuarantine=false;const lanes=new Map(),jobs=new Set(),quarantined=new Set();
 function schedule(command){
  const keys=scope(command),mutation=!readOnly.has(command.action);
  if(jobs.size>=maxQueued)return Promise.reject(new Error('queue_full; command not executed'));
  const prior=keys===null?[barrier,...lanes.values()]:keys.length?[barrier,...keys.map(key=>lanes.get(key))]:[];
  const task=Promise.all(prior).then(async()=>{
   if(mutation&&(globalQuarantine||keys===null&&quarantined.size||keys?.some(key=>quarantined.has(key))))throw new Error('tab_quarantined; earlier action timed out and may still have effects. Inspect state; do not repeat it.');
   const abort=new AbortController();let timer;
   try{return await Promise.race([
    Promise.resolve().then(()=>run(command,abort.signal)),
    new Promise((_,reject)=>{timer=setTimeout(()=>{
     if(mutation){if(keys===null)globalQuarantine=true;else for(const key of keys)quarantined.add(key);}
     reject(new Error('command_timeout; '+(mutation?'action may have occurred; affected tab is quarantined':'read did not complete; no action was repeated')));
     abort.abort();
    },timeout(command));})
   ]);}finally{clearTimeout(timer);}
  });
  const settled=task.catch(()=>{});jobs.add(settled);
  if(keys===null){barrier=settled;lanes.clear();}else for(const key of keys)lanes.set(key,settled);
  void settled.then(()=>{jobs.delete(settled);if(keys)for(const key of keys)if(lanes.get(key)===settled)lanes.delete(key);});
  return task;
 }
 return {schedule,async drain(){await Promise.all([...jobs]);},state(){return {queued_commands:jobs.size,quarantined_tabs:[...quarantined],global_quarantine:globalQuarantine};}};
}
module.exports={createCommandScheduler,scope};
