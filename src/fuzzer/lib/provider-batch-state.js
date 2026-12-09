/** A result from a different explorer revision cannot certify the new coverage. */
export function providerBatchState(previous,revision){
 const changed=previous&&previous.engineRevision!==revision;
 return {engineRevision:revision,startedAt:changed||!previous?new Date().toISOString():previous.startedAt,
  runs:changed?[]:previous?.runs||[],previousRuns:[...(previous?.previousRuns||[]),...(changed?previous.runs||[]:[])]};
}
