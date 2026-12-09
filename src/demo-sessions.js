'use strict';
const {randomUUID}=require('node:crypto');
function createDemoSession(sessionFactory,NetworkTap){
  const partition='hardfire-demo-'+randomUUID();
  const browserSession=sessionFactory.fromPartition(partition);
  const networkTap=new NetworkTap(browserSession);networkTap.install();
  return {partition,browserSession,networkTap,sessionIsolated:true};
}
function catalogURL(value){
  let url;try{url=new URL(value);}catch{throw new Error('catalog_url must be an absolute HTTP(S) catalog URL');}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw new Error('catalog_url must be HTTP(S), without embedded credentials');
  return url.href;
}
function requireIdle(tab){if(tab.recorder?.recording)throw new Error('Save the active HAR before changing this demo session');}
async function clearDemoCookies(tab){
  requireIdle(tab);
  if(!tab.sessionIsolated||!tab.browserSession)throw new Error('shared_session: renew this legacy tab instead; other tabs may share its cookies');
  await tab.view.webContents.loadURL('about:blank');
  await tab.browserSession.clearStorageData({storages:['cookies']});
  return {tab_id:tab.id,cookies_cleared:true,url:'about:blank',next_action:'Open a fresh demo from its catalog; do not reuse an expired demo URL.'};
}
async function renewDemoSession(tabs,{tab_id,catalog_url}){
  const url=catalogURL(catalog_url),old=tabs.resolve(tab_id);requireIdle(old);
  const fresh=await tabs.new({url,activate:false});
  if(fresh.navigation_error)throw Object.assign(new Error('session_renew_failed: new catalog did not finish loading; original tab retained'),{code:'session_renew_failed',tab_id:fresh.id,old_tab_id:old.id,next_action:'Inspect the new tab using hardfire_tabs. The original session was not closed.'});
  // Close only after the new catalog loaded successfully. No shared storage is erased.
  await tabs.close(old.id);
  tabs.activate(fresh.id);
  return {old_tab_id:old.id,tab_id:fresh.id,session_isolated:true,catalog_url:url,next_action:'Select the requested DEMO from the catalog using current references. No login was performed.'};
}
module.exports={createDemoSession,clearDemoCookies,renewDemoSession,catalogURL};
