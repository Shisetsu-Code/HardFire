'use strict';
const test=require('node:test');const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createRelayAgent}=require('../src/chatgpt/relay-agent');
class Socket extends EventEmitter {readyState=1;sent=[];send(value){this.sent.push(value);}close(){this.readyState=3;}}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
async function setup(callTool,limits={}){
 const socket=new Socket();const tools=['hardfire_click','hardfire_screenshot','hardfire_status','hardfire_tabs','hardfire_tab_activate','hardfire_sequence'];
 const client={connect:async()=>{},listTools:async()=>tools.map(name=>({name})),callTool,close:async()=>{}};
 const agent=createRelayAgent({client,config:{url:'https://control.example',token:'test'},socketFactory:()=>socket,limits});
 await agent.start();socket.emit('open');return {agent,socket};
}
const cmd=(id,action,tab_id,extra={})=>({type:'command',command:{id,action,args:{...(tab_id===undefined?{}:{tab_id}),...extra}}});
const ok={content:[{type:'text',text:'done'}]};
test('blocked tab does not block another tab or status; same tab keeps order',async()=>{
 const held=deferred(),calls=[];const {agent}=await setup(async(name,args)=>{calls.push([name,args.tab_id]);if(name==='hardfire_click'&&args.tab_id===32)return held.promise;return ok;});
 const first=agent.handle(cmd('a','hardfire_click',32)),same=agent.handle(cmd('b','hardfire_screenshot',32));
 const other=agent.handle(cmd('c','hardfire_screenshot',33)),status=agent.handle(cmd('d','hardfire_status'));
 try{await tick();assert.deepEqual(calls.map(x=>x.join(':')).sort(),['hardfire_click:32','hardfire_screenshot:33','hardfire_status:']);}
 finally{held.resolve(ok);await Promise.all([first,same,other,status]);await agent.stop();}
});
test('global operation waits for tab commands and blocks later tab commands',async()=>{
 const held=deferred(),calls=[];const {agent}=await setup(async(name,args)=>{calls.push(name+':'+args.tab_id);if(name==='hardfire_click')return held.promise;return ok;});
 const first=agent.handle(cmd('a','hardfire_click',32)),global=agent.handle(cmd('b','hardfire_tab_activate',33)),after=agent.handle(cmd('c','hardfire_screenshot',34));
 try{await tick();assert.deepEqual(calls,['hardfire_click:32']);held.resolve(ok);await Promise.all([first,global,after]);assert.deepEqual(calls,['hardfire_click:32','hardfire_tab_activate:33','hardfire_screenshot:34']);}
 finally{held.resolve(ok);await agent.stop();}
});
test('timeout returns a result and quarantines uncertain tab effects without blocking other tabs',async()=>{
 const held=deferred(),calls=[];const {agent,socket}=await setup(async(name,args)=>{calls.push(args.tab_id);return args.tab_id===32?held.promise:ok;},{commandTimeout:15});
 try{await agent.handle(cmd('a','hardfire_click',32));await agent.handle(cmd('b','hardfire_click',32));await agent.handle(cmd('c','hardfire_click',33));await agent.handle(cmd('a','hardfire_click',32));
 const results=socket.sent.filter(x=>typeof x==='string').map(x=>JSON.parse(x)).filter(x=>x.type==='result');
 assert.match(results.find(x=>x.id==='a').result.content[0].text,/command_timeout/);
 assert.match(results.find(x=>x.id==='b').result.content[0].text,/tab_quarantined/);assert.deepEqual(calls,[32,33]);
 }finally{held.resolve(ok);await agent.stop();}
});
test('read timeout does not quarantine tab and replay stays bound to command id',async()=>{
 const held=deferred();let count=0;const {agent,socket}=await setup(async()=>++count===1?held.promise:ok,{commandTimeout:15});
 try{await agent.handle(cmd('a','hardfire_screenshot',32));await agent.handle(cmd('b','hardfire_screenshot',32));assert.equal(count,2);
 held.resolve({content:[{type:'image',mimeType:'image/jpeg',data:Buffer.from('late').toString('base64')}]});await tick();
 assert.equal(socket.sent.filter(Buffer.isBuffer).length,0);assert.equal(socket.sent.filter(x=>typeof x==='string'&&JSON.parse(x).id==='a'&&JSON.parse(x).type==='result').length,1);
 }finally{held.resolve(ok);await agent.stop();}
});
test('multi-tab sequences reserve every affected tab',async()=>{
 const held=deferred(),calls=[];const {agent}=await setup(async(name,args)=>{calls.push(name+':'+args.tab_id);return name==='hardfire_sequence'?held.promise:ok;});
 const sequence=agent.handle(cmd('a','hardfire_sequence',32,{steps:[{action:'click',args:{tab_id:33}}]}));
 const same=agent.handle(cmd('b','hardfire_click',33)),other=agent.handle(cmd('c','hardfire_click',34));
 try{await tick();assert.deepEqual(calls,['hardfire_sequence:32','hardfire_click:34']);}
 finally{held.resolve(ok);await Promise.all([sequence,same,other]);await agent.stop();}
});
test('commands without an explicit tab stay exclusive and timed-out globals protect mutations',async()=>{
 const held=deferred(),calls=[];const {agent,socket}=await setup(async name=>{calls.push(name);return name==='hardfire_click'?held.promise:ok;},{commandTimeout:15});
 try{await agent.handle(cmd('a','hardfire_click'));await agent.handle(cmd('b','hardfire_click',33));await agent.handle(cmd('c','hardfire_status'));
 assert.deepEqual(calls,['hardfire_click','hardfire_status']);assert.equal(agent.state().global_quarantine,true);
 assert.ok(socket.sent.some(x=>typeof x==='string'&&JSON.parse(x).id==='b'&&JSON.parse(x).result.content[0].text.includes('tab_quarantined')));
 }finally{held.resolve(ok);await agent.stop();}
});
test('queue overload refuses work before effects',async()=>{
 const held=deferred(),calls=[];const {agent,socket}=await setup(async(_,args)=>{calls.push(args.tab_id);return held.promise;},{queued:1});
 const first=agent.handle(cmd('a','hardfire_click',32));
 try{await agent.handle(cmd('b','hardfire_click',33));await tick();assert.deepEqual(calls,[32]);assert.ok(socket.sent.some(x=>typeof x==='string'&&JSON.parse(x).id==='b'&&JSON.parse(x).result.content[0].text.includes('queue_full')));}
 finally{held.resolve(ok);await first;await agent.stop();}
});
test('parallel images retain distinct command IDs despite out-of-order completion',async()=>{
 const held=deferred();const jpeg={content:[{type:'image',mimeType:'image/jpeg',data:Buffer.from('jpeg').toString('base64')}]};
 const {agent,socket}=await setup(async(_,args)=>args.tab_id===32?held.promise:jpeg);
 const first=agent.handle(cmd('a','hardfire_screenshot',32));await agent.handle(cmd('b','hardfire_screenshot',33));held.resolve(jpeg);await first;
 const ids=socket.sent.filter(Buffer.isBuffer).map(frame=>JSON.parse(frame.subarray(4,4+frame.readUInt32BE(0))).command_id);
 assert.deepEqual(ids,['b:image:0','a:image:0']);await agent.stop();
});
