import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

/** A hidden local worker; a missing response is UNKNOWN, never an empty successful OCR. */
export function createLocalOcrWorker({spawnProcess=spawn,timeoutMs=8000}={}){
 let child=null,closed=false,sequence=0,tail=Promise.resolve(),buffer='',pending=null;
 const unavailable=error=>({available:false,text:'',lines:[],error});
 const stop=()=>{child?.kill();child=null;buffer='';};
 const fail=error=>{if(pending){clearTimeout(pending.timer);pending.resolve(unavailable(error));pending=null;}stop();};
 const start=()=>{
  const instance=spawnProcess('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',fileURLToPath(new URL('./visual-ocr.ps1',import.meta.url))],{windowsHide:true,stdio:['pipe','pipe','pipe']});child=instance;
  instance.on('error',e=>{if(child===instance)fail('OCR_WORKER_ERROR: '+e.code);});instance.on('exit',()=>{if(child===instance){if(pending)fail('OCR_WORKER_EXIT');else{child=null;buffer='';}}});
  instance.stdin.on('error',()=>{if(child===instance)fail('OCR_WRITE_FAILED');});
  instance.stderr.on('data',()=>{});
  instance.stdout.on('data',bytes=>{if(child!==instance)return;buffer+=bytes.toString();if(buffer.length>1024*1024){fail('OCR_OUTPUT_TOO_LARGE');return;}let newline;
   while((newline=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);let result;try{result=JSON.parse(line);}catch{continue;}
    if(pending&&result.id===pending.id){clearTimeout(pending.timer);const resolve=pending.resolve;pending=null;resolve(result.available===true&&typeof result.text==='string'&&Array.isArray(result.lines)?result:unavailable(result.error||'OCR_INVALID_RESPONSE'));}
   }
  });
 };
 return {
  recognize(imagePath){
   const work=async()=>{if(closed)return unavailable('OCR_CLOSED');try{if(!child)start();}catch(e){return unavailable('OCR_START_FAILED: '+e.message);}
    return new Promise(resolve=>{const id=++sequence;pending={id,resolve,timer:setTimeout(()=>fail('OCR_TIMEOUT'),timeoutMs)};
     child.stdin.write(JSON.stringify({id,path:path.resolve(imagePath)})+'\n',error=>{if(error)fail('OCR_WRITE_FAILED');});
    });};
   const result=tail.then(work,work);tail=result.catch(()=>{});return result;
  },
  async close(){closed=true;if(pending)fail('OCR_CLOSED');stop();await tail;}
 };
}
