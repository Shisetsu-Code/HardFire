/** Configure a single live tab; never change the supervisor's wall clock. */
export async function configureSessionSpeed(controller,tabId,speed=4){
 if(![1,2,4,8].includes(speed))throw RangeError('speed must be 1, 2, 4 or 8');
 const result={tab_id:tabId,requested:speed,effective:null,fallback:false,at:new Date().toISOString()};
 if(typeof controller.setSpeed!=='function')return {...result,error:'SPEED_CONTROL_UNAVAILABLE'};
 try{
  const applied=await controller.setSpeed({tab_id:tabId,speed});
  if(applied?.speed!==speed)throw Error('SPEED_NOT_VERIFIED');
  return {...result,effective:speed};
 }catch{
  result.error='SPEED_APPLICATION_FAILED';result.fallback=true;
  try{const fallback=await controller.setSpeed({tab_id:tabId,speed:1});if(fallback?.speed===1)result.effective=1;}catch{}
  return result;
 }
}

export function createSpeedMonitor(controller,tabId,{speed=4,stallMs=20000,now=()=>Date.now()}={}){
 let report=null,lastKey=null,lastProgress=now(),reverted=false;
 const initialize=async()=>{report=await configureSessionSpeed(controller,tabId,speed);return report;};
 async function observe({key,sequence,busy}){
  const marker=JSON.stringify([key,sequence]);
  if(!busy||marker!==lastKey){lastKey=marker;lastProgress=now();}
  if(busy&&!reverted&&report?.effective>1&&now()-lastProgress>=stallMs){
   reverted=true;const prior=report;
   report={...await configureSessionSpeed(controller,tabId,1),requested:speed,
    previous:prior.effective,reason:'NO_PROGRESS_AT_ACCELERATED_SPEED',fallback:true};
  }
  return report;
 }
 return {initialize,observe};
}
