/** Resolve the actual frame owner, including about:blank frames inheriting the launcher's origin. */
export async function resolveNolimitPoint(connection,{frameId,viewport,point}){
 const {frameTree}=await connection.send('Page.getFrameTree');if(frameTree.frame.id===frameId)return {x:point.x,y:point.y,owner:null};
 const {backendNodeId}=await connection.send('DOM.getFrameOwner',{frameId});const {model}=await connection.send('DOM.getBoxModel',{backendNodeId});const q=model.content;if(!Array.isArray(q)||q.length!==8||!q.every(Number.isFinite)||viewport.width<=0||viewport.height<=0)throw Error('FRAME_GEOMETRY_UNVERIFIED');
 // Rotated/skewed frames require another coordinate contract; do not guess.
 if(Math.abs(q[1]-q[3])>.5||Math.abs(q[0]-q[6])>.5||q[2]<=q[0]||q[7]<=q[1])throw Error('FRAME_GEOMETRY_UNVERIFIED');
 return {x:q[0]+point.x*(q[2]-q[0])/viewport.width,y:q[1]+point.y*(q[7]-q[1])/viewport.height,owner:backendNodeId};
}

export async function assertNolimitCanvas(connection,{contextId,sessionId,point}){
 const out=await connection.send('Runtime.evaluate',{expression:`document.elementFromPoint(${point.x},${point.y})?.tagName==='CANVAS'`,contextId,returnByValue:true},sessionId);
 if(out.result?.value!==true)throw Error('CANVAS_OCCLUDED_OR_FRAME_UNVERIFIED');
}
