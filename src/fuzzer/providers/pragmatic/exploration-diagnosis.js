const explanations={
 QUIET_TIMEOUT:'El clic no produjo una transición observable después de los reintentos.',
 OPERATION_TIMEOUT:'La operación no volvió a la interfaz base dentro del tiempo disponible.',
 CHOICE_NO_PROGRESS:'Se pulsó una opción visible, pero la pantalla no avanzó.',
 CHOICE_DEPTH_LIMIT:'Quedan elecciones por recorrer; se alcanzó el límite de profundidad.',
 CHOICE_NOT_AVAILABLE:'La ruta repetida no mostró la opción prevista.',
 CHOICE_NOT_OBSERVED:'No reapareció una elección necesaria para repetir la ruta.',
 CHOICE_ACTION_FAILED:'No se pudo pulsar la opción visible en una zona libre.',
 UNRESOLVED_DRAWING:'Un control activo carece de una zona visible comprobada.',
 CONTROL_DISCOVERY_GAP:'Hay controles nuevos que no se incorporaron al recorrido.',
 REPLAY_MISMATCH:'La repetición llegó a una pantalla distinta de la esperada.',
 DEADLINE:'Se agotó el tiempo; la ruta quedó guardada para continuar.',
 ACTION_LIMIT:'Se agotó el presupuesto de acciones; la ruta quedó guardada.',
 DEPTH_LIMIT:'Queda una ruta fuera del límite de profundidad configurado.'
 ,PAYLOAD_REPLAY_DEFERRED:'La repetición por red quedó guardada para la próxima ejecución, sin volver a pulsar controles.'
 ,PAYLOAD_REPLAY_TRANSPORT_FAILED:'No se recibió una respuesta completa a la repetición del payload.'
 ,PAYLOAD_REPLAY_RESPONSE_UNVERIFIED:'La respuesta no permitió confirmar que el servidor procesó el payload repetido.'
 ,PAYLOAD_REPLAY_SERVER_REJECTED:'El servidor rechazó el payload repetido; la operación no se marca como satisfactoria.'
 ,PAYLOAD_REPLAY_PATH_DIVERGED:'La nueva tirada aleatoria siguió otro camino. La repetición completa no es concluyente; se conservó el resultado visual original.'
 ,PAYLOAD_REPLAY_REQUEST_LIMIT:'La repetición por red alcanzó el límite de solicitudes y quedó sin verificar.'
};
export function diagnoseExploration({nodes=[],edges=[],pending=[],attemptHistory=[],queue=[]}){
 const discovered=new Set(),selected=new Set();
 for(const e of edges)for(const d of e.operation?.decisions||[]){const prefix=JSON.stringify([e.from,e.action,d.id]);for(const c of d.options||[])discovered.add(prefix+c.key);if(d.action?.ok!==false)selected.add(prefix+d.selected);}
 const waiting=pending.every(p=>['DEADLINE','ACTION_LIMIT','DEPTH_LIMIT','CHOICE_DEPTH_LIMIT','PAYLOAD_REPLAY_DEFERRED'].includes(p.reason));
 const warnings=edges.filter(e=>e.operation?.ok&&e.operation.warning).map(e=>({...e.operation.warning,explanation:'El payload se repitió y fue aceptado por el servidor. El final original no se comprendió; queda guardado como aviso, no como error de la operación.',action:e.action,route:nodes.find(n=>n.key===e.from)?.route||[],choicePlan:e.choicePlan||[]}));
 return {version:1,status:pending.length?(waiting?'INCOMPLETE':'BLOCKED'):'COMPLETED',scope:'OBSERVED_CONTROLS',
  needsHuman:pending.some(p=>!['DEADLINE','ACTION_LIMIT','CHOICE_DEPTH_LIMIT','PAYLOAD_REPLAY_DEFERRED'].includes(p.reason)),warnings,
  queued:queue.length,persistentPending:pending.length-queue.length,recoveredAttempts:attemptHistory.filter(t=>edges.some(e=>e.from===t.state&&e.action===t.action&&JSON.stringify(e.choicePlan||[])===JSON.stringify(t.choicePlan||[])&&(e.operation?.ok||(!e.operation&&e.to!==e.from)))).length,
  choices:{discovered:discovered.size,selected:selected.size},
  operations:{verified:edges.filter(e=>e.operation?.ok).length,failedAttempts:edges.filter(e=>e.operation&&!e.operation.ok).length,replayedAccepted:edges.filter(e=>e.operation?.payloadReplay?.ok||e.operation?.ok&&e.operation.completionSource==='payload-replay').length,finalUnclear:warnings.length},
  controlsObserved:nodes.reduce((n,s)=>n+(s.controls?.length||0),0),
  blockers:pending.map(p=>({reason:p.reason,explanation:explanations[p.reason]||'La ruta no pudo completarse; consultar el error y la evidencia adjuntos.',action:p.action,route:p.route,choicePlan:p.choicePlan||[],attempts:p.attempt||0,evidence:p.evidence,detail:p.detail,error:p.error}))};
}
