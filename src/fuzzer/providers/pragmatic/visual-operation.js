import {createVisualTracker} from './visual-completion.js';
// Compare the actual option surfaces; no label interpretation or OCR is involved.
export function choiceSurfaceDifference(a,b,choices){
 if(!a?.bitmap||!b?.bitmap||!a.bitmapSize||!b.bitmapSize)return 0;
 const color=(f,x,y,k)=>f.bitmap[(Math.min(f.bitmapSize.height-1,Math.floor(y*f.bitmapSize.height))*f.bitmapSize.width+Math.min(f.bitmapSize.width-1,Math.floor(x*f.bitmapSize.width)))*4+k];
 let maximum=0;
 for(const c of choices){const r=c.drawn_rect||c.hit_rect;if(!r||!b.viewport?.width||!b.viewport?.height)continue;let total=0,count=0;const tiles=new Map();
  for(let y=0;y<24;y++)for(let x=0;x<32;x++){const nx=(r.x+(x+.5)*r.width/32)/b.viewport.width,ny=(r.y+(y+.5)*r.height/24)/b.viewport.height;if(nx<0||nx>=1||ny<0||ny>=1)continue;const key=Math.floor(y/4)*8+Math.floor(x/4),tile=tiles.get(key)||{total:0,count:0};for(let k=0;k<3;k++){const delta=Math.abs(color(a,nx,ny,k)-color(b,nx,ny,k));total+=delta;count++;tile.total+=delta;tile.count++;}tiles.set(key,tile);}
  // Local changes such as a new option value must not disappear in the mean
  // of a much larger button. Weight a tile to avoid reacting to one noisy pixel.
  if(count)maximum=Math.max(maximum,total/(count*255),...[...tiles.values()].map(t=>t.total/(t.count*255*5)));
 }return maximum;
}
/** Completion decisions use interface pixels. Transport and runtime data remain diagnostics. */
export async function finishVisualOperation(a,before,initial,{reference,choicePlan=[],maxChoiceDepth=8,initialFrames=[],actionStartedAt,deadline=Infinity,timeoutMs=180000,pollMs=500,onPhase=async()=>{}}={}){
 const purchase=initial.operation?.purchaseTransaction,newPurchase=!!purchase&&JSON.stringify(purchase)!==JSON.stringify(before.operation?.purchaseTransaction);
 const started=a.now(),kind=newPurchase?'purchase':initial.operation?.kind||'unknown',submission=newPurchase?purchase:initial.operation?.transaction;
 let until=Math.min(deadline,started+timeoutMs);
 const tracker=createVisualTracker({reference}),decisions=[],verificationChoices=[],continuations=[],visualEvidence=[],verificationRefusals=[];
 let current=initial,observation=null,endClicked=false,verificationStarted=false,bonusCompleted=false,spinUnavailable=false,lastVerificationAttempt=-Infinity,lastContinue=-Infinity,choiceMarker=null,lastState=null;
 let choiceAt=-Infinity,choiceActivity=false,choiceStableAt=null,choiceTraffic=null;
 let choiceInitialFrame=null,choicePreviousFrame=null;
 let selectedChoiceKey=null;
 let discoveryGapSince=null;
 if(before.visual)tracker.observe(before.visual);tracker.markAction({kind,at:actionStartedAt??before.visual?.capturedAt??started});
 const retain=async frame=>{if(frame&&a.retainVisual)visualEvidence.push(await a.retainVisual(frame));};
 for(const frame of initialFrames){const seen=tracker.observe(frame);if(seen.state!==lastState){await retain(frame);lastState=seen.state;}}
 const result=(ok,reason)=>({ok,reason,kind,completionSource:'visual',submitted:!!submission,submissionAcknowledged:submission?.complete===true,submission,bonusCompleted,normalSpinVerified:ok,verificationRequired:kind==='purchase',decisions,verificationChoices,continuations,visualEvidence,verificationRefusals,diagnostic:{reason,visibleChoices:(current.choices||[]).map(c=>({key:c.key,path:c.path,activation:c.activation})),unresolvedControls:current.unresolvedOperationControls||[],selectedPath:decisions.map(d=>d.selected),expectedPath:choicePlan,canAutomaticallyRetry:['CHOICE_NO_PROGRESS','CHOICE_ACTION_FAILED','OPERATION_TIMEOUT','CONTROL_DISCOVERY_GAP'].includes(reason)},blockers:ok?[]:[...(observation?.reasons||['VISUAL_FRAME_UNAVAILABLE']),...(verificationStarted?['VISUAL_SPIN_NOT_VERIFIED']:[]),...(spinUnavailable?['NORMAL_SPIN_CONTROL_UNAVAILABLE']:[])],termination:{state:observation?.state,confidence:observation?.confidence,metrics:observation?.metrics,stableFrames:observation?.stableFrames,motionAt:observation?.motionAt},elapsedMs:a.now()-started,snapshot:current});
 while(a.now()<until){
  if(!current.visual)return result(false,'VISUAL_FRAME_UNAVAILABLE');
  observation=tracker.observe(current.visual);
  if(observation.state!==lastState){await retain(current.visual);lastState=observation.state;}
  if(observation.state==='ERROR')return result(false,'VISIBLE_ERROR');
  if(!current.wager?.menuOpen&&!(current.choices||[]).length&&(current.unresolvedOperationControls||[]).length){
   discoveryGapSince??=a.now();if(observation.actionVerified||a.now()-discoveryGapSince>=20000)return result(false,'CONTROL_DISCOVERY_GAP');
  }else discoveryGapSince=null;
  const blocked=(current.choices||[]).length>0||current.wager?.menuOpen||observation.state==='MENU';
  if(!blocked&&a.clickCenter&&a.now()-lastContinue>=3000){
   const action=await a.clickCenter();continuations.push({kind:'PERIODIC_OUTSIDE_CLICK',ok:action?.ok,point:action?.point,timeMs:a.now()-started});lastContinue=a.now();
   await a.sleep(pollMs);current=await a.snapshot();continue;
  }
  if(observation.actionVerified&&!endClicked&&!(current.choices||[]).length&&!current.wager?.menuOpen&&a.clickCenter){
   const action=await a.clickCenter({endOfRound:true});continuations.push({kind:'END_OF_ROUND_OUTSIDE_CLICK',ok:action?.ok,point:action?.point,timeMs:a.now()-started});
   if(action?.ok!==true)return result(false,'END_OF_ROUND_CLICK_FAILED');endClicked=true;await a.sleep(pollMs);current=await a.snapshot();continue;
  }
  if(verificationStarted&&observation.actionVerified){await retain(current.visual);return result(true,'OPERATION_COMPLETE');}
  if(!verificationStarted&&observation.actionVerified){
   if(decisions.length<choicePlan.length)return result(false,'CHOICE_NOT_OBSERVED');
   if(kind==='spin'){bonusCompleted=true;await retain(current.visual);return result(true,'OPERATION_COMPLETE');}
   bonusCompleted=true;
   if(a.now()-lastVerificationAttempt>=2000){
    lastVerificationAttempt=a.now();await retain(current.visual);await onPhase('VERIFYING_NORMAL_SPIN');
    const click=await a.spinVisual(reference,current.visual);spinUnavailable=click?.ok!==true;
    if(spinUnavailable){if(click?.frame)await retain(click.frame);verificationRefusals.push({reason:click?.reason,state:click?.classification?.state,metrics:click?.classification?.metrics,timeMs:a.now()-started});if(verificationRefusals.length>6)verificationRefusals.shift();}
    else{verificationStarted=true;endClicked=false;lastContinue=-Infinity;tracker.markAction({kind:'verification-spin',at:click.startedAt??a.now()});lastState=null;await onPhase('AWAITING_NORMAL_SPIN');
     for(const frame of click.frames||[]){const seen=tracker.observe(frame);if(seen.state!==lastState){await retain(frame);lastState=seen.state;}}
    }
   }
  }else if((current.choices||[]).length){
   const choices=current.choices||[];if(!choices.length)return result(false,'CHOICE_NOT_OBSERVED');
   const marker=JSON.stringify(choices.map(c=>c.key));
   if(choiceMarker===marker){
    const surfaces=choices.length>1?choices.filter(c=>c.key!==selectedChoiceKey):choices;
    const hasGeometry=surfaces.some(c=>c.drawn_rect||c.hit_rect);
    const changed=choiceSurfaceDifference(choiceInitialFrame,current.visual,surfaces)>.004;
    const optionMotion=choiceSurfaceDifference(choicePreviousFrame,current.visual,surfaces)>.015;
    if(changed)choiceActivity=true;
    if(observation.motion||optionMotion||current.traffic!==choiceTraffic){if(!hasGeometry)choiceActivity=true;choiceStableAt=null;choiceTraffic=current.traffic;}
    else if(choiceActivity&&choiceStableAt===null)choiceStableAt=a.now();
    choicePreviousFrame=current.visual;
    if(choiceActivity&&choiceStableAt!==null&&a.now()-choiceStableAt>=1500&&a.now()-choiceAt>=3000)choiceMarker=null;
    else if(!choiceActivity&&a.now()-choiceAt>=20000)return result(false,'CHOICE_NO_PROGRESS');
   }
   if(marker!==choiceMarker){
    const family=verificationStarted?verificationChoices:decisions,planned=verificationStarted?null:choicePlan[decisions.length],selected=planned?choices.find(c=>c.key===planned):choices[0];
    if(!selected)return result(false,'CHOICE_NOT_AVAILABLE');
    if(family.length>=maxChoiceDepth)return result(false,'CHOICE_DEPTH_LIMIT');
    const decision={id:JSON.stringify(family.map(d=>d.selected)),parent:family.at(-1)?.id??null,options:choices.map(({key,name,event,labels,path,activation,classification})=>({key,name,event,labels,path,activation,classification})),selected:selected.key,evidence:current.evidence};
    family.push(decision);await retain(current.visual);const action=await a.choose(selected);decision.action=action;
    if(action?.ok!==true)return result(false,'CHOICE_ACTION_FAILED');
    // A new stage needs its own completion window; the job deadline stays fixed.
    until=Math.min(deadline,Math.max(until,a.now()+timeoutMs));
    choiceMarker=marker;choiceAt=a.now();choiceActivity=false;choiceStableAt=null;choiceTraffic=current.traffic;choiceInitialFrame=current.visual;choicePreviousFrame=current.visual;selectedChoiceKey=selected.key;
   }
  }
  if(!(current.choices||[]).length){choiceMarker=null;choiceActivity=false;choiceStableAt=null;}
  await a.sleep(pollMs);current=await a.snapshot();
 }
 await retain(current.visual);return result(false,'OPERATION_TIMEOUT');
}
