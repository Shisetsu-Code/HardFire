'use strict';
const {boundedOperation}=require('./browser-operation');

function tabError(id,available=[]) { return Object.assign(new Error('tab_not_found: select an existing game tab using hardfire_tabs'), {code:'tab_not_found',requested_tab_id:id,available_tab_ids:available,next_action:'Call hardfire_tabs and use its current game tab IDs. Do not retry an action on another tab automatically.'}); }
class BrowserTabs {
  constructor(options) { this.options=options; }
  summary(tab) {
    const wc=tab.view?.webContents;
    const chromium = process.versions.chrome;
    const platform = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[process.platform];
    const browser = process.env.HARDFIRE_RUNNER_BROWSER === '1' && chromium && platform
      ? { runner_browser: 'Chrome ' + chromium.split('.')[0] + ' ' + platform } : {};
    return {id:tab.id,type:tab.kind,...browser,title:wc?.getTitle?.() || tab.title || '',
      url:wc?.getURL?.() || tab.url || '',loadState:wc?.isCrashed?.() ? 'crashed' : tab.loadError ? 'failed' : wc?.isLoading?.() ? 'loading':'complete',
      loadError:tab.loadError || undefined,
      speed:tab.kind==='game' ? (tab.speed || 1) : null,
      session_isolated:tab.kind==='game' ? Boolean(tab.sessionIsolated) : null,
      active:this.options.getActiveTab?.()?.id === tab.id};
  }
  alive(tab) { try{return Boolean(tab?.view?.webContents && !tab.view.webContents.isDestroyed());}catch{return false;} }
  list() { return this.options.listTabs().filter(tab=>this.alive(tab)).flatMap(tab=>{try{return [this.summary(tab)];}catch{return [];}}); }
  resolve(id) {
    const error=()=>tabError(id,this.list().filter(tab=>tab.type==='game').map(tab=>tab.id));
    if (id !== undefined && (!Number.isInteger(id) || id < 1)) throw error();
    const tab=id === undefined ? this.options.getActiveTab?.() : this.options.listTabs().find(tab=>tab.id===id);
    if (!tab || tab.kind !== 'game' || !this.alive(tab)) throw error();
    return tab;
  }
  async new({url='about:blank',activate=true}={}) {
    if (typeof activate !== 'boolean') throw new Error('activate must be boolean');
    if (url !== 'about:blank' && (typeof url !== 'string' || !['http:','https:'].includes(new URL(url).protocol))) throw new Error('url must be HTTP or HTTPS');
    const tab=await this.options.createTab(url,{activate});
    if (!tab) throw new Error('tab_creation_failed: browser window is unavailable');
    try {
      await boundedOperation(()=>tab.navigationReady,{timeoutMs:this.options.operationTimeoutMs || 30000,code:'navigation_timeout',details:{tab_id:tab.id,outcome_unknown:true}});
    } catch(error) {
      // The tab exists even when its document failed. Return its ID so callers
      // can inspect/recover it instead of creating an orphan on every retry.
      return {...this.summary(tab),loadState:error.code==='navigation_timeout'?'loading':'failed',loadError:error.message,navigation_error:error.code || 'navigation_failed'};
    }
    return this.summary(tab);
  }
  activate(id) { const tab=this.resolve(id); this.options.activateTab(tab.id);return this.summary(tab); }
  async close(id) {
    const tab=this.resolve(id);
    if (tab.recorder?.recording) throw new Error('Save the HAR before closing this recording tab');
    await this.options.closeTab(tab.id,{createReplacement:false});
    return {closed:tab.id};
  }
}
module.exports={BrowserTabs};
