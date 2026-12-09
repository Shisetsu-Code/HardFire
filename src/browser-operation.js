'use strict';

// Bounds the reply, not the underlying browser action. Never replay a timed-out
// action: Chromium may have applied it before the connection stopped replying.
function boundedOperation(operation, {timeoutMs=30000, code='browser_timeout', details={}, subscribe}={}) {
  return new Promise((resolve,reject)=>{
    let settled=false, unsubscribe;
    const abort=new AbortController();
    const finish=(error,value)=>{
      if(settled)return;
      settled=true;clearTimeout(timer);unsubscribe?.();
      if(error){abort.abort(error);reject(error);}else resolve(value);
    };
    const timer=setTimeout(()=>finish(Object.assign(new Error(`${code}: browser did not reply within ${timeoutMs} ms; inspect current state before another action`),{code,...details})),timeoutMs);
    unsubscribe=subscribe?.(error=>finish(error));
    if(settled)unsubscribe?.();
    Promise.resolve().then(()=>{if(!settled)return operation(abort.signal);}).then(value=>finish(null,value),error=>finish(error));
  });
}
module.exports={boundedOperation};
