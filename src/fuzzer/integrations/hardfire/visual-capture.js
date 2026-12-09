import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {withSurfaceLock,bitmapHasPaint} from './paint-guard.js';
const recent=new Map();
async function sampleVisualFrame(controller,tabId,{artifactDir,writeImage,readRenderedUi}={}){
  const wc=controller.withTab(tabId)._wc();wc.invalidate?.();
  const viewport=await wc.executeJavaScript(`(()=>{const f=[...document.querySelectorAll('iframe')].find(e=>e.src.startsWith('https://demogamesfree.pragmaticplay.net/'));const r=f?.getBoundingClientRect();return r?{x:Math.max(0,Math.round(r.x)),y:Math.max(0,Math.round(r.y)),width:Math.round(r.width),height:Math.round(r.height)}:{x:0,y:0,width:innerWidth,height:innerHeight};})()`);
  if(viewport.width<=0||viewport.height<=0)throw Error('VISUAL_VIEWPORT_EMPTY');
  const ui=readRenderedUi?await readRenderedUi():null;
  const image=await wc.capturePage(viewport);if(image.isEmpty())throw Error('VISUAL_CAPTURE_EMPTY');
  const size=image.getSize(),ocrImage=size.width>1280?image.resize({width:1280}):image;
  const sample=size.width>240?image.resize({width:240}):image,sampleSize=sample.getSize(),bitmap=sample.getBitmap();
  const imagePath=path.join(artifactDir,'visual-frames',randomUUID()+'.png');
  if(writeImage)await writeImage(imagePath,ocrImage.toPNG());else{await fs.mkdir(path.dirname(imagePath),{recursive:true});await fs.writeFile(imagePath,ocrImage.toPNG());}
  const menuOpen=(ui?.controls||[]).some(c=>c.hit_rect&&/(?:BuyWindow|FSPurchaseWindow|PurchaseWindow)\//.test(c.path||'')&&/(?:ButtonYes|ButtonNo|ButtonOpt\d+)$/.test(c.path||''));
  return {capturedAt:Date.now(),imagePath,viewport,imageSize:size,bitmap,bitmapSize:sampleSize,painted:bitmapHasPaint(bitmap),menuOpen};
}
async function analyzeVisualFrame(frame,{artifactDir,ocrWorker,writeImage,maxFrames=24}={}){
 frame.ocr=ocrWorker?await ocrWorker.recognize(frame.imagePath):{available:false,disabled:true};
 if(!writeImage){const files=recent.get(artifactDir)||[];files.push(frame.imagePath);while(files.length>maxFrames){const old=files.shift();await fs.unlink(old).catch(e=>{if(e.code!=='ENOENT')throw e;});}recent.set(artifactDir,files);}
 return frame;
}
export async function captureVisualFrame(controller,tabId,options={}){
 const frame=await withSurfaceLock(async()=>{await controller.tabs.activate(tabId);await new Promise(r=>setTimeout(r,150));return sampleVisualFrame(controller,tabId,options);});
 return analyzeVisualFrame(frame,options);
}
/** Activation, final validation, click and early captures are one surface transaction. OCR runs afterward. */
export async function captureVisualAction(controller,tabId,{action,validate,delays=[0,100,150],...options}={}){
 const result=await withSurfaceLock(async()=>{
  await controller.tabs.activate(tabId);await new Promise(r=>setTimeout(r,150));
  const before=await sampleVisualFrame(controller,tabId,options);
  if(!await validate(before))return {ok:false,reason:'BASE_NOT_CONFIRMED',frame:before};
  const startedAt=Date.now(),acted=await action(before);if(acted?.ok!==true)return {...acted,ok:false,frame:before};
  const frames=[];for(const delay of delays){if(delay)await new Promise(r=>setTimeout(r,delay));frames.push(await sampleVisualFrame(controller,tabId,options));}
  return {ok:true,startedAt,frames,frame:before};
 });
 result.frame=await analyzeVisualFrame(result.frame,options);
 for(const frame of result.frames||[])await analyzeVisualFrame(frame,options);
 return result;
}
export async function retainVisualFrame(frame,artifactDir){
 const dir=path.join(artifactDir,'visual-evidence');await fs.mkdir(dir,{recursive:true});const imagePath=path.join(dir,path.basename(frame.imagePath));await fs.copyFile(frame.imagePath,imagePath);
 return {imagePath,capturedAt:frame.capturedAt,viewport:frame.viewport,ocr:frame.ocr,renderedText:frame.renderedText};
}
