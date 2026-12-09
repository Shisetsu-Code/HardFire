/** Inputs are active controls already associated with a visible drawing by the UI scanner. */
export function visibleContinuationControls(controls){
 return (controls||[]).filter(b=>b.hit_rect&&b.path&&(b.handlers||[]).some(h=>{
  const events=[h.event,h.catEventPress,h.catEventRelease,h.catEventClick].filter(Boolean).join(' ');
  return /(?:ContinuePressed|Pressed_Continue|ConfirmIntro|Intro.*Start|FreeSpinsWindow(?:Win|Lose)CollectPressed|BonusRoundsOnContinuePressed)/i.test(events)&&!/Buy|Purchase/i.test(events);
 })).map(b=>({...b,key:b.path}));
}
export function visibleContinuationPrompt(labels){
 return (labels||[]).find(label=>/(?:PRESS|CLICK|TAP).{0,40}(?:CONTINUE|CONTINUAR|TO START)|CLICK.{0,10}ANYWHERE/i.test(label.text||''))||null;
}
/** Pick inside the canvas, outside all observed hit areas, with a safety margin. */
export function selectContinuationPoint(viewport,controls=[],{margin=12,continuationPrompt=false,endOfRound=false}={}){
 const {width:w,height:h}=viewport||{};if(!Number.isFinite(w)||!Number.isFinite(h)||w<=0||h<=0)return null;
 const continuations=new Set(visibleContinuationControls(controls).map(c=>c.path));
 const excluded=controls.filter(c=>{
  const r=c.hit_rect,identity=JSON.stringify([c.path,c.name,c.handlers]);
  const purchaseOrChoice=/buy|purchase|confirm|bet|(?:pressed_|\/|\b)spin(?:button|\b)|choice|pick|option|gamble/i.test(identity);
  if(endOfRound&&!purchaseOrChoice&&r?.width>=w*.8&&r?.height>=h*.8)return false;
  return !(continuationPrompt&&(continuations.has(c.path)||/(?:^|\/)(?:(?:Win)?ContinueButton|ButtonContinue)$/.test(c.path||'')));
 });
 const inset=Math.min(24,w/10,h/10),rects=excluded.map(c=>c.hit_rect).filter(r=>r&&[r.x,r.y,r.width,r.height].every(Number.isFinite)&&r.width>0&&r.height>0);
 const candidates=[[w-inset,inset],[inset,inset],[w-inset,h-inset],[inset,h-inset],[w/2,inset],[w/2,h-inset],[inset,h/2],[w-inset,h/2]];
 for(const [x,y] of candidates)if(!rects.some(r=>x>=r.x-margin&&x<=r.x+r.width+margin&&y>=r.y-margin&&y<=r.y+r.height+margin))return {x,y};
 return null;
}
