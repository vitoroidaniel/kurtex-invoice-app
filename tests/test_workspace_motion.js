const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const js=fs.readFileSync('static/js/app.js','utf8'), security=fs.readFileSync('static/js/main-security.js','utf8');
const context={window:{matchMedia:()=>({matches:false})}};vm.createContext(context);
vm.runInContext(js.slice(js.indexOf('function loadingRows('),js.indexOf('function showScreen(')),context);
assert.equal((context.loadingRows(3).match(/class="loading-row"/g)||[]).length,3);
assert.ok(!js.includes('animateResults('),'no whole-list animation on refresh');
assert.ok(js.includes('reconcileRecordTable(container,markup)'),'desktop records reconcile by row id');
for(const path of ['static/pages/app-desktop.html','static/pages/app-mobile.html']){
 const html=fs.readFileSync(path,'utf8');
 assert.match(html,/id="entry-feedback"[^>]*role="status"/);
 assert.match(html,/id="toast"[^>]*role="status"/);
}
const css=fs.readFileSync('static/css/app-base.css','utf8');
assert.match(css,/\.toast\{[^}]*inset:auto 24px 24px auto/);
assert.doesNotMatch(css,/@keyframes workspace-enter\{[^\n]*opacity/);
vm.runInContext(security.slice(security.indexOf('function deviceLabel('),security.indexOf('function securityState(')),context);
assert.equal(context.deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS) CriOS/159 Mobile Safari/604').title,'Chrome on iPhone');
assert.equal(context.deviceLabel('Mozilla/5.0 (Windows NT 10.0) Chrome/159 Safari/537 Edg/159').title,'Edge on Windows');
assert.equal(context.deviceLabel('Mozilla/5.0 (Macintosh) Version/18 Safari/605').title,'Safari on Mac');
for(const path of ['static/pages/app-desktop.html','static/pages/app-mobile.html']){
  const html=fs.readFileSync(path,'utf8');
  for(const id of ['agent-security','agent-sessions','agent-mfa-description','agent-session-count','s-name','settings-theme','agent-password-form','agent-mfa-start','agent-mfa-confirm']){
    assert.equal(html.split('id="'+id+'"').length-1,1,path+' '+id);
  }
}
console.log('Settings structure, readable device labels, loading rows and reduced motion passed');
