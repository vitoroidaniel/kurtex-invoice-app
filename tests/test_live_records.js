const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('static/js/app.js','utf8');
const context={navigator:{onLine:true},document:{hidden:false,getElementById:()=>null,addEventListener:()=>{}},setInterval:()=>1,clearInterval:()=>{},console};
vm.createContext(context);
vm.runInContext(`let user={id:'agent'},entries=[{id:'delete-me'}],unitProfiles={},serviceIntervals={},syncTimer=null;let refreshes=0;let calls=0;let requests=[];function updateSyncIndicator(){};function writeCachedEntries(){};async function flushOfflineQueue(){};function readOfflineQueue(){return []};function mergeEntries(rows){return rows};async function api(){calls++;return new Promise(resolve=>requests.push(resolve));}`+source.slice(source.indexOf('let syncInFlight=null'),source.indexOf('// ── Enter app'))+';refreshWorkspace=()=>refreshes++;',context);
const run=x=>vm.runInContext(x,context);
(async()=>{
 const tick=()=>new Promise(resolve=>setImmediate(resolve));
 const first=run('doSync()');await tick();assert.equal(run('calls'),1);
 const duplicate=run('doSync()');await tick();assert.equal(run('calls'),1);
 run("beginWorkspaceWrite();entries=[];endWorkspaceWrite()");
 run("requests.shift()({entries:[{id:'delete-me'}]})");
 await first;await tick();assert.equal(run('entries.length'),0,'late snapshot must not resurrect deleted row');
 assert.equal(run('calls'),2,'one fresh sync follows write');
 run("requests.shift()({entries:[]})");await duplicate;await tick();
 assert.equal(run('entries.length'),0);
 assert.equal(run('refreshes'),1);
 console.log('Single-flight sync and stale response protection passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
