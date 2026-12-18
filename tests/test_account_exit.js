const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const source=fs.readFileSync('static/js/dialogs.js','utf8'),app=fs.readFileSync('static/js/app.js','utf8'),css=fs.readFileSync('static/css/app-login.css','utf8');
function element(){
 const classes=new Set();return {className:'',textContent:'',children:[],attrs:{},events:{},
 classList:{add:n=>classes.add(n),remove:n=>classes.delete(n),contains:n=>classes.has(n)},append(...nodes){this.children.push(...nodes)},replaceChildren(...nodes){this.children=nodes},setAttribute(k,v){this.attrs[k]=v},removeAttribute(k){delete this.attrs[k]},addEventListener(k,fn){this.events[k]=fn},focus(){this.focused=true},close(){this.open=false},showModal(){this.open=true},remove(){this.removed=true}};
}
let box;const previous=element();previous.isConnected=true;
const names=['h2','p','.oil-dialog-confirm','.oil-dialog-alt','input','.oil-dialog-cancel','.oil-dialog-close','.oil-dialog-input','label','form','#oil-dialog-message','.oil-dialog-actions'];
const context={window:{},document:{activeElement:previous,createElement(tag){const el=element();if(tag==='dialog'){el.nodes=Object.fromEntries(names.map(n=>[n,element()]));el.querySelector=n=>el.nodes[n];}return el;},body:{append(n){box=n;}}}};
vm.createContext(context);vm.runInContext(source,context);
const open=()=>context.window.oilDialog({title:'Leave this account?',alternate:'Switch account',confirm:'Sign out',danger:true,variant:'account-exit'});
(async()=>{
 let result=open();assert.ok(box.open);assert.ok(box.classList.contains('account-exit-dialog'));
 const q=n=>box.nodes[n];assert.deepEqual(q('.oil-dialog-actions').children,[q('.oil-dialog-alt'),q('.oil-dialog-confirm'),q('.oil-dialog-cancel')]);
 assert.equal(q('.oil-dialog-alt').children[1].children[0].textContent,'Switch account');
 assert.match(q('.oil-dialog-confirm').children[1].children[1].textContent,/saved session/);
 assert.ok(q('.oil-dialog-cancel').focused,'Cancel is the safe initial focus');
 q('.oil-dialog-cancel').onclick();assert.equal(await result,null);assert.ok(previous.focused);
 result=open();box.nodes['.oil-dialog-alt'].onclick();assert.equal(await result,'alternate');
 result=open();box.nodes['.oil-dialog-confirm'].onclick();assert.equal(await result,'confirm');
 result=open();box.events.cancel({preventDefault(){}});assert.equal(await result,null);
 result=context.window.oilDialog({title:'Delete record?',message:'Permanent',confirm:'Delete',danger:true});
 assert.ok(!box.classList.contains('account-exit-dialog'));assert.equal(box.nodes['.oil-dialog-confirm'].textContent,'Delete');
 box.nodes['.oil-dialog-close'].onclick();assert.equal(await result,null);
 assert.match(app,/variant:'account-exit'/);
 assert.match(css,/saved-account-choice:hover,#screen-login \.saved-account-forget:hover\{background:transparent\}/);
 assert.match(css,/login-password-toggle:hover\{[^}]*background:transparent\}/);
 console.log('Account exit choice order, cancellation, switch, sign-out and normal dialog behavior passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
