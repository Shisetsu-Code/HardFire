'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {buildRuntimePatch}=require('../src/runtime-patch');
function fixture(){
 let now=100,id=0;const scheduled=[];
 class Document{get hidden(){return true;}get visibilityState(){return 'hidden';}}
 const document=new Document();
 Object.assign(document,{hasFocus:()=>false,getAnimations:()=>[],querySelectorAll:()=>[],addEventListener:()=>{}});
 const context={performance:{now:()=>now},Date:{now:()=>1000000+now},Document,document,CustomEvent:class{},addEventListener:()=>{},dispatchEvent:()=>{}};
 for(const name of ['setTimeout','setInterval','requestAnimationFrame'])context[name]=(...args)=>{scheduled.push([name,...args]);return ++id;};
 for(const name of ['clearTimeout','clearInterval','cancelAnimationFrame'])context[name]=()=>{};
 context.window=context;vm.createContext(context);
 return {context,scheduled,advance:value=>{now=value;},run:speed=>vm.runInContext(buildRuntimePatch(speed,true),context)};
}
test('a fresh1x document keeps native clocks,timers,animation and visibility functions',()=>{
 const f=fixture(),c=f.context;
 const before={now:c.performance.now,date:c.Date.now,timeout:c.setTimeout,interval:c.setInterval,raf:c.requestAnimationFrame,focus:c.document.hasFocus};
 f.run(1);
 assert.equal(c.performance.now,before.now);
 assert.equal(c.Date.now,before.date);
 assert.equal(c.setTimeout,before.timeout);
 assert.equal(c.setInterval,before.interval);
 assert.equal(c.requestAnimationFrame,before.raf);
 assert.equal(c.document.hasFocus,before.focus);
 assert.equal(c.document.hidden,true);
 assert.deepEqual(f.scheduled,[]);
 f.advance(125);assert.equal(c.performance.now(),125);assert.equal(c.Date.now(),1000125);
});
test('explicit acceleration still works after starting with a native1x document',()=>{
 const f=fixture();f.run(1);f.run(4);f.advance(125);
 assert.equal(f.context.performance.now(),200);
 assert.equal(f.context.Date.now(),1000200);
 assert.equal(f.context.__HAR_BROWSER_GET_SPEED__(),4);
 f.context.__HAR_BROWSER_SET_SPEED__(1);f.advance(150);
 assert.equal(f.context.performance.now(),225);
});
