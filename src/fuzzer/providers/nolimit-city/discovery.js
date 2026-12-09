/** Evaluated by CDP on live PIXI containers. Read-only: no dispatch or handler invocation. */
export function scanContainers(){
 const canvas=[...document.querySelectorAll('canvas')].find(c=>c.getBoundingClientRect().width>100),box=canvas?.getBoundingClientRect(),viewport={width:innerWidth,height:innerHeight};
 if(!box)return {supported:false,reason:'CANVAS_UNAVAILABLE',controls:[],viewport};
 const interaction=this.interaction,boundary=this.rootBoundary;
 if(!interaction?.hitTest&&!boundary?.hitTest)return {supported:false,reason:'PIXI_HIT_TEST_UNAVAILABLE',controls:[],viewport};
 const all=Array.from(this).slice(0,4),roots=all.filter(n=>Array.isArray(n.children)&&n.children.length),controls=[],seen=new Set(),aliases=new Map();
 const baseProps={spinButton:'spin',autoplayButton:'autoplay',autoPlayButton:'autoplay',soundButton:'sound',settingsButton:'settings',menuButton:'settings',betPlusButton:'base_bet',betMinusButton:'base_bet'};
 for(const n of all)for(const [prop,role] of Object.entries(baseProps))if(n[prop]&&typeof n[prop]==='object')aliases.set(n[prop],role);
 const events=['pointertap','click','tap','pointerdown','mousedown','touchstart','pointerup','mouseup','touchend'];
 const walk=(n,p,visible,depth)=>{if(!n||seen.has(n)||seen.size>=30000||depth>70)return;seen.add(n);visible=visible&&n.visible!==false&&n.renderable!==false&&(n.worldAlpha??n.alpha??1)>.02;if(!visible)return;
 for(const [prop,role] of Object.entries(baseProps))if(n[prop]&&typeof n[prop]==='object')aliases.set(n[prop],role);
 const name=String(n.name||n.constructor?.name||'node').slice(0,70),key=p+'/'+name;const handlers=events.flatMap(event=>{const v=n._events?.[event];return (Array.isArray(v)?v:v?[v]:[]).filter(x=>typeof (x.fn??x)==='function').map(x=>({event,name:(x.fn??x).name||'anonymous'}));});
 if((n.interactive===true||['static','dynamic'].includes(n.eventMode))&&n.enabled!==false&&n.disabled!==true&&handlers.length){let r;try{r=n.getBounds();}catch{}if(r&&[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>2&&r.height>2){
 const resolution=this.resolution||1,sx=box.width/(canvas.width/resolution),sy=box.height/(canvas.height/resolution),x=Math.max(box.x,box.x+r.x*sx),y=Math.max(box.y,box.y+r.y*sy),right=Math.min(box.right,box.x+(r.x+r.width)*sx),bottom=Math.min(box.bottom,box.y+(r.y+r.height)*sy);
 if(right>x&&bottom>y){const labels=[],textures=[],q=[n],arts=new Set();while(q.length&&arts.size<50){const a=q.shift();if(!a||arts.has(a))continue;arts.add(a);if(typeof a.text==='string')labels.push(a.text.slice(0,100));for(const id of a.texture?.textureCacheIds??[])textures.push(id);q.push(...(a.children||[]));}controls.push({key,path:key,name,role:aliases.get(n)??(key.includes('/SlotKeypadView[')&&['bet-level','FAST_SPIN','PROMO_BUTTON'].includes(name)?'known_keypad':null),labels:[...new Set(labels)],textures:[...new Set(textures)].slice(0,8),handlers,rect:{x,y,width:right-x,height:bottom-y},z:controls.length,_node:n});}}
 }
 for(let i=0;i<(n.children?.length??0);i++)walk(n.children[i],key+'['+i+']',visible,depth+1);};
 for(let i=0;i<roots.length;i++)walk(roots[i],'root'+i,true,0);
 // The deepest interactive target owns a point; parents remain unavailable when entirely covered.
 for(const c of controls){const r=c.rect;c.hit_points=[[.5,.5],[.25,.25],[.75,.25],[.25,.75],[.75,.75]].map(([x,y])=>({x:r.x+r.width*x,y:r.y+r.height*y})).filter(p=>{if(interaction?.hitTest||boundary?.hitTest){let hit;try{const world={x:(p.x-box.x)*(canvas.width/(this.resolution||1))/box.width,y:(p.y-box.y)*(canvas.height/(this.resolution||1))/box.height};hit=interaction?.hitTest?interaction.hitTest(world,roots[0]):boundary.hitTest(world.x,world.y);}catch{return false;}if(hit!==c._node)return false;}return !controls.some(o=>o!==c&&o.path.startsWith(c.path+'[')&&p.x>=o.rect.x&&p.x<=o.rect.x+o.rect.width&&p.y>=o.rect.y&&p.y<=o.rect.y+o.rect.height);});delete c._node;}
 return {supported:true,provider:'nolimit_city',viewport,controls:controls.filter(c=>c.hit_points.length),visited:seen.size,roots:roots.length,truncated:this.length>30000,canvas:{width:canvas.width,height:canvas.height,cssWidth:box.width,cssHeight:box.height}};
}
