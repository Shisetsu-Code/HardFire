'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {BrowserTabs}=require('../src/browser-tabs');
const {HardFireController}=require('../src/hardfire-controller');
const {PageConnection}=require('../src/page-connection');
function fixture(){
 const wc=new EventEmitter(),dbg=new EventEmitter();let dead=false,attached=true;
 Object.assign(dbg,{isAttached:()=>attached,attach:()=>{attached=true;},sendCommand:async()=>({})});
 Object.assign(wc,{debugger:dbg,isDestroyed:()=>dead,getURL:()=> 'https://demo.test/',getTitle:()=> 'Demo',isLoading:()=>false,loadURL:async()=>{},capturePage:async()=>({toJPEG:()=>Buffer.from('jpeg')})});
 const tab={id:7,kind:'game',view:{webContents:wc,getBounds:()=>({width:800,height:600})}};
 const options={listTabs:()=>[tab],getActiveTab:()=>tab,operationTimeoutMs:20};
 return {wc,dbg,tab,options,controller:new HardFireController(options),destroy:()=>{dead=true;wc.emit('destroyed');},detach:()=>{attached=false;dbg.emit('detach',{},'target_closed');}};
}
test('a failed initial URL does not poison subsequent explicit navigation',async()=>{
 const f=fixture();let loaded;f.tab.navigationReady=Promise.reject(new Error('ERR_CONNECTION_RESET'));
 f.wc.loadURL=async url=>{loaded=url;};
 const result=await f.controller.open('https://recovered.test/');
 assert.equal(loaded,'https://recovered.test/');assert.equal(result.tab_id,7);
});
test('failed new-tab navigation returns the created ID for recovery',async()=>{
 const f=fixture();f.tab.navigationReady=Promise.reject(new Error('ERR_NAME_NOT_RESOLVED'));
 const tabs=new BrowserTabs({...f.options,createTab:()=>f.tab});
 const result=await tabs.new({url:'https://offline.test/'});
 assert.equal(result.id,7);assert.equal(result.loadState,'failed');assert.match(result.loadError,/ERR_NAME_NOT_RESOLVED/);
});
test('stale tab diagnostics report valid IDs and never act on another tab',()=>{
 const f=fixture();let error;try{f.controller.withTab(88);}catch(e){error=e;}
 assert.equal(error.code,'tab_not_found');assert.deepEqual(error.available_tab_ids,[7]);assert.match(error.next_action,/hardfire_tabs/);
});
test('destroyed entries cannot crash tab inventory',()=>{
 const f=fixture();f.destroy();f.wc.getTitle=()=>{throw new Error('Object has been destroyed');};
 assert.deepEqual(new BrowserTabs(f.options).list(),[]);
});
test('a stuck CDP click times out without replay and next command can succeed',async()=>{
 const f=fixture();let count=0;
 f.dbg.sendCommand=()=>{count++;return new Promise(()=>{});};
 const c=new PageConnection(f.wc,{commandTimeoutMs:20});
 await assert.rejects(c.send('Input.dispatchMouseEvent'),e=>e.code==='cdp_timeout'&&e.outcome_unknown===true);
 assert.equal(count,1);assert.equal(c.leases,0);
 f.dbg.sendCommand=async()=>({ok:true});assert.deepEqual(await c.send('Runtime.evaluate'),{ok:true});f.destroy();
});
test('closing a tab rejects in-flight CDP immediately and clears leases',async()=>{
 const f=fixture();f.dbg.sendCommand=()=>new Promise(()=>{});
 const c=new PageConnection(f.wc,{commandTimeoutMs:10000});
 const pending=c.send('Runtime.evaluate');f.destroy();
 await assert.rejects(pending,e=>e.code==='tab_not_found');assert.equal(c.leases,0);
});
test('debugger detach invalidates tracking, frames and pending operations',async()=>{
 const f=fixture();let count=0;f.dbg.sendCommand=async()=>{count++;return {};};
 const c=new PageConnection(f.wc,{commandTimeoutMs:30});await c.startTracking();
 c.sessions.add('old-session');c.frameMap.set('old',{});const generation=c.generation;
 f.dbg.sendCommand=()=>new Promise(()=>{});const pending=c.send('Runtime.evaluate');f.detach();
 await assert.rejects(pending,e=>e.code==='debugger_detached');
 assert.ok(c.generation>generation);assert.equal(c.sessions.size,0);assert.equal(c.frameMap.size,0);
 f.dbg.sendCommand=async()=>{count++;return {};};await c.startTracking();assert.equal(count,2);f.destroy();
});
test('failed network tracking can be retried after recovery',async()=>{
 const f=fixture();let calls=0;f.dbg.sendCommand=async()=>{if(++calls===1)throw new Error('temporary attach failure');return {};};
 const c=new PageConnection(f.wc,{commandTimeoutMs:20});
 await assert.rejects(c.startTracking(),/temporary/);await c.startTracking();assert.equal(calls,2);f.destroy();
});
test('snapshot capture and navigation have bounded failure times',async()=>{
 const f=fixture();f.wc.capturePage=()=>new Promise(()=>{});
 await assert.rejects(f.controller.screenshot(),e=>e.code==='screenshot_timeout');
 f.wc.loadURL=()=>new Promise(()=>{});
 await assert.rejects(f.controller.open('https://slow.test/'),e=>e.code==='navigation_timeout'&&e.tab_id===7);
});

test('a timed-out wait for initial navigation cannot issue a late navigation',async()=>{
 const f=fixture();let ready,loads=0;f.tab.navigationReady=new Promise(resolve=>{ready=resolve;});f.wc.loadURL=async()=>{loads++;};
 await assert.rejects(f.controller.open('https://late.test/'),e=>e.code==='navigation_timeout');ready();await new Promise(resolve=>setTimeout(resolve,5));assert.equal(loads,0);
});
test('HAR save completes even when a response-body command never replies',async()=>{
 const {HarRecorder}=require('../src/har-recorder');const f=fixture();f.wc.id=7;
 f.dbg.sendCommand=method=>method==='Network.getResponseBody'?new Promise(()=>{}):Promise.resolve({});
 const recorder=new HarRecorder(f.wc,{commandTimeoutMs:20,stopDrainMs:0});await recorder.start();
 let error;const pending=recorder._sendCommand('Network.getResponseBody',{requestId:'stuck'}).catch(e=>{error=e;}).finally(()=>recorder.pendingBodies.delete(pending));recorder.pendingBodies.add(pending);
 const result=await recorder.stop();assert.equal(error.code,'cdp_timeout');assert.equal(recorder.recording,false);assert.ok(result.log);f.destroy();
});
test('one broken event observer cannot block the remaining observers',()=>{
 const f=fixture();const c=new PageConnection(f.wc);let observed=0;c.subscribe(()=>{throw new Error('bad recorder');});c.subscribe(()=>{observed++;});
 assert.doesNotThrow(()=>f.dbg.emit('message',{},'Page.frameDetached',{frameId:'child'}));assert.equal(observed,1);f.destroy();
});

test('explicit navigation can replace an initially stuck document after bootstrap',async()=>{
 const f=fixture();let loads=0;f.tab.initializationReady=Promise.resolve();f.tab.navigationReady=new Promise(()=>{});f.wc.loadURL=async()=>{loads++;};
 await f.controller.open('https://replacement.test/');assert.equal(loads,1);
});
test('failed renewal keeps the original demo session available',async()=>{
 const {renewDemoSession}=require('../src/demo-sessions');let closed=false;
 const tabs={resolve:()=>({id:7}),new:async()=>({id:8,navigation_error:'navigation_failed'}),close:async()=>{closed=true;},activate:()=>{throw new Error('must not activate');}};
 await assert.rejects(renewDemoSession(tabs,{tab_id:7,catalog_url:'https://demo.test/'}),e=>e.code==='session_renew_failed'&&e.old_tab_id===7&&e.tab_id===8);assert.equal(closed,false);
});

test('MCP returns recoverable stale-ID diagnostics and stays available',async t=>{
 const {startLocalMcp}=require('../src/local-mcp');const f=fixture();const server=await startLocalMcp(f.controller,{port:0});t.after(()=>server.stop());
 const response=await fetch(server.endpoint,{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'hardfire_click_relative',arguments:{tab_id:99,rx:0.5,ry:0.5}}}),signal:AbortSignal.timeout(5000)});
 const body=await response.json();assert.equal(body.result.isError,true);const error=JSON.parse(body.result.content[0].text);assert.equal(error.requested_tab_id,99);assert.deepEqual(error.available_tab_ids,[7]);assert.match(error.next_action,/hardfire_tabs/);assert.equal((await fetch(server.health)).status,200);
});
