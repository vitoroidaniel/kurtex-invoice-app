const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('static/js/workspace-header.js','utf8'),app=fs.readFileSync('static/js/app.js','utf8');
const ctx={};vm.createContext(ctx);
vm.runInContext(source.slice(source.indexOf('function csvCell('),source.indexOf('function exportUnits(')),ctx);
assert.equal(ctx.csvCell('a"b'),'"a""b"');
assert.equal(ctx.csvCell('=SUM(A1)'),"\"'=SUM(A1)\"");
assert.equal(ctx.csvCell('  +1'),"\"'  +1\"");
assert.equal(ctx.csvCell('0123'),'"0123"');
assert.ok(source.includes("oillog_attention_read_v2_"));
assert.ok(source.includes("Records need your attention"));
assert.ok(source.includes("Service overdue"));
assert.ok(!source.includes("activityActionLabel"));
const ids=['workspace-header','header-theme','header-export','header-notifications','notification-panel','notification-list','export-panel','sync-pill','chicago-time','head-title'];
for (const name of ['app-desktop','app-mobile']){
 const html=fs.readFileSync('static/pages/'+name+'.html','utf8');
 for(const id of ids)assert.equal(html.split('id="'+id+'"').length-1,1,name+': '+id);
 for(const type of ['filtered','all','units','share'])assert.ok(html.includes('data-export="'+type+'"'));
}
assert.ok(app.includes("document.startViewTransition"));
assert.ok(app.includes("prefers-reduced-motion: reduce"));
console.log('Header: unique shared controls, notifications watermark, safe CSV, theme fallback passed');

// Normal successful sync is silent; offline, queued and rejected writes remain explicit.
let queue=[],hidden=false,label={textContent:''};
const pill={classList:{toggle(name,value){if(name==='hidden')hidden=value;}}};
const syncContext={document:{getElementById:id=>id==='sync-pill'?pill:label},navigator:{onLine:true},readOfflineQueue:()=>queue};
vm.createContext(syncContext);
vm.runInContext(app.slice(app.indexOf('function updateSyncIndicator('),app.indexOf('async function flushOfflineQueue(')),syncContext);
syncContext.updateSyncIndicator();assert.equal(hidden,true);assert.equal(label.textContent,'');
queue=[{id:1}];syncContext.updateSyncIndicator();assert.equal(hidden,false);assert.equal(label.textContent,'Syncing · 1');
queue=[{id:1,syncError:true}];syncContext.updateSyncIndicator();assert.equal(label.textContent,'1 pending review');
queue=[];syncContext.navigator.onLine=false;syncContext.updateSyncIndicator();assert.equal(hidden,false);assert.equal(label.textContent,'Offline');
syncContext.navigator.onLine=true;syncContext.updateSyncIndicator(true);assert.equal(hidden,false);assert.equal(label.textContent,'Connection interrupted');
syncContext.updateSyncIndicator();assert.equal(hidden,true);
console.log('Header sync indicator: silent success and visible exception states passed');
