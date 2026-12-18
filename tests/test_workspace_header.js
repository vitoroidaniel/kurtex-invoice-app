const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('static/js/workspace-header.js','utf8'),app=fs.readFileSync('static/js/app.js','utf8');
const ctx={};vm.createContext(ctx);
vm.runInContext(source.slice(source.indexOf('function csvCell('),source.indexOf('function exportUnits(')),ctx);
assert.equal(ctx.csvCell('a"b'),'"a""b"');
assert.equal(ctx.csvCell('=SUM(A1)'),"\"'=SUM(A1)\"");
assert.equal(ctx.csvCell('  +1'),"\"'  +1\"");
assert.equal(ctx.csvCell('0123'),'"0123"');
const readFns=source.slice(source.indexOf('const timestamp='),source.indexOf('function saveRead('));
vm.runInContext('let events=[{timestamp:10},{timestamp:20},{timestamp:30}],readThrough=10;'+readFns+';this.count=unreadCount;this.latest=newest;',ctx);
assert.equal(ctx.count(),2);assert.equal(ctx.latest(),30);
vm.runInContext('readThrough=newest()',ctx);assert.equal(ctx.count(),0);
const ids=['workspace-header','header-theme','header-export','header-notifications','notification-panel','notification-list','export-panel','sync-pill','chicago-time','head-title'];
for (const name of ['app-desktop','app-mobile']){
 const html=fs.readFileSync('static/pages/'+name+'.html','utf8');
 for(const id of ids)assert.equal(html.split('id="'+id+'"').length-1,1,name+': '+id);
 for(const type of ['filtered','all','units','share'])assert.ok(html.includes('data-export="'+type+'"'));
}
assert.ok(app.includes("document.startViewTransition"));
assert.ok(app.includes("prefers-reduced-motion: reduce"));
console.log('Header: unique shared controls, notifications watermark, safe CSV, theme fallback passed');
