const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const events={};
const context={self:{location:{origin:'https://example.test'},addEventListener:(name,cb)=>events[name]=cb},URL,fetch:()=>Promise.resolve({ok:false})};
vm.runInNewContext(fs.readFileSync('static/service-worker.js','utf8'),context);
for(const path of ['/auth/status','/auth/status?fresh=123','/auth/security','/api/sync','/api/notifications','/admin','/admin?fresh=123','/admin-login','/admin/auth/status','/admin/api/users','/admin/logout','/logout','/static/pages/admin.html']){
 let captured=false;
 events.fetch({request:{method:'GET',url:'https://example.test'+path,mode:'navigate'},respondWith(){captured=true}});
 assert.equal(captured,false,path+' must bypass cache');
}
let intercepted=false;
events.fetch({request:{method:'GET',url:'https://example.test/',mode:'navigate'},respondWith(){intercepted=true}});
assert.equal(intercepted,true);
console.log('Service worker authentication bypass passed');
