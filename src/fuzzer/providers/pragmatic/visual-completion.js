/** Completion compares painted interface pixels, without reading text. */
export const defaultVisualCalibration={version:2,uiDistanceMax:.115,spinDistanceMax:.16,motionDistanceMin:.025,stableFrames:3,stableMs:5000,aspectTolerance:.03};
const inside=(x,y,r)=>x>=r.x&&x<=r.x+r.width&&y>=r.y&&y<=r.y+r.height;
const volatileUi=(x,y)=>(x<.25&&y>=.1&&y<.88)||(x>=.18&&x<=.75&&y>.85)||y<.1;
function rgb(frame,x,y){const {width,height}=frame.bitmapSize,index=(Math.min(height-1,Math.floor(y*height))*width+Math.min(width-1,Math.floor(x*width)))*4;return [frame.bitmap[index+2],frame.bitmap[index+1],frame.bitmap[index]];}
const distance=(a,b)=>a.reduce((n,v,i)=>n+Math.abs(v-b[i]),0)/(255*3);
export function buildVisualReference(frames,{spinRect,volatileRects=[]}={}){
 const base=frames[0];if(!base||!spinRect||!base.painted||!base.bitmapSize)return {version:2,valid:false,reasons:['REFERENCE_UNAVAILABLE']};
 const uiPoints=[],spinPoints=[],step=Math.max(1,Math.floor(base.bitmapSize.width/80));
 for(let py=0;py<base.bitmapSize.height;py+=step)for(let px=0;px<base.bitmapSize.width;px+=step){const x=(px+.5)/base.bitmapSize.width,y=(py+.5)/base.bitmapSize.height,color=rgb(base,x,y);
  if(inside(x,y,spinRect))spinPoints.push([x,y,...color]);
  else if(!volatileUi(x,y)&&!frames.some(f=>distance(color,rgb(f,x,y))>.04)&&(x<.18||x>.88||y>.88)&&!volatileRects.some(r=>inside(x,y,r)))uiPoints.push([x,y,...color]);
 }
 return {version:2,valid:uiPoints.length>=12&&spinPoints.length>=12,viewport:base.viewport,spinRect,uiPoints,spinPoints,imagePath:base.imagePath,sourceFrames:frames.map(f=>f.imagePath)};
}
const match=(points,frame)=>points.reduce((sum,p)=>sum+distance(p.slice(2),rgb(frame,p[0],p[1])),0)/points.length;
export function classifyVisualFrame(frame,reference,calibration=defaultVisualCalibration){
 const c={...defaultVisualCalibration,...calibration},evidence={imagePath:frame.imagePath,capturedAt:frame.capturedAt},unknown=reason=>({state:'UNKNOWN',confidence:0,reasons:[reason],evidence});
 if(!reference?.valid)return unknown('REFERENCE_UNAVAILABLE');if(!frame.painted||!frame.bitmapSize||!frame.bitmap)return unknown('SURFACE_NOT_PAINTED');
 if(Math.abs(frame.viewport.width/frame.viewport.height-reference.viewport.width/reference.viewport.height)>c.aspectTolerance)return unknown('VIEWPORT_CHANGED');
 if(frame.menuOpen)return {state:'MENU',confidence:1,reasons:['OBSERVED_MENU_CONTROLS'],evidence};
 if(frame.choiceCount>0)return {state:'CHOICE',confidence:1,reasons:['OBSERVED_CHOICE_CONTROLS'],evidence};
 const uiPoints=reference.uiPoints.filter(p=>!volatileUi(p[0],p[1]));if(uiPoints.length<12)return unknown('REFERENCE_UI_TOO_SMALL');
 const uiDistance=match(uiPoints,frame),spinDistance=match(reference.spinPoints,frame),metrics={uiDistance,spinDistance};
 if(uiDistance>c.uiDistanceMax||spinDistance>c.spinDistanceMax)return {...unknown('BASE_NOT_CONFIRMED'),metrics};
 return {state:'BASE_READY',confidence:Math.min(1-uiDistance,1-spinDistance),reasons:['REFERENCE_AND_SPIN_MATCH'],metrics,spinRect:reference.spinRect,evidence};
}
function frameDistance(a,b){if(a.bitmapSize.width!==b.bitmapSize.width||a.bitmapSize.height!==b.bitmapSize.height)return null;let total=0,count=0;for(let i=0;i<a.bitmap.length;i+=16){for(let k=0;k<3;k++)total+=Math.abs(a.bitmap[i+k]-b.bitmap[i+k]);count+=3;}return count?total/(count*255):0;}
export function createVisualTracker({reference,calibration=defaultVisualCalibration}={}){
 const c={...defaultVisualCalibration,...calibration};let previous=null,action=null,motionAt=null,baseSince=null,baseFrames=0;
 return {markAction(value){action=value;motionAt=null;baseSince=null;baseFrames=0;},observe(frame){const result=classifyVisualFrame(frame,reference,c),delta=previous?frameDistance(frame,previous):null,motion=delta!==null&&delta>c.motionDistanceMin&&frame.painted===true;
  if(action&&frame.capturedAt>=action.at&&motion&&result.state==='UNKNOWN'&&result.metrics?.spinDistance>c.spinDistanceMax)motionAt=frame.capturedAt;
  if(result.state==='BASE_READY'){if(baseSince===null){baseSince=frame.capturedAt;baseFrames=1;}else baseFrames++;}else{baseSince=null;baseFrames=0;}
  previous=frame;const stableReady=baseFrames>=c.stableFrames&&frame.capturedAt-baseSince>=c.stableMs;
  return {...result,motion,delta,motionAt,stableReady,stableFrames:baseFrames,actionVerified:!!action&&motionAt!==null&&stableReady&&baseSince>=motionAt};
 }};
}
