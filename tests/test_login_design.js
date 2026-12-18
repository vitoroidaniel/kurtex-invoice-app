const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const js=fs.readFileSync('static/js/app.js','utf8');
for(const path of ['static/pages/app-desktop.html','static/pages/app-mobile.html']){
 const html=fs.readFileSync(path,'utf8');
 const login=html.slice(html.indexOf('id="screen-login"'),html.indexOf('id="screen-add"'));
 assert.match(login,/login-visual/);
 assert.match(login,/type="password" id="l-password"/);
 assert.match(login,/type="button"[^>]*id="l-password-toggle"[^>]*aria-pressed="false"/);
 assert.match(login,/type="checkbox" id="l-remember"/);
 assert.match(login,/login-check/);
 assert.match(login,/id="saved-account-picker"/);
 assert.doesNotMatch(login,/admin sign-in|sign in to log|web console|field entry/i);
 assert.match(html,/app-login\.css\?v=47/);
}
const css=fs.readFileSync('static/css/app-login.css','utf8');
assert.match(css,/login-remember input:checked\+\.login-check/);
assert.match(css,/login-remember input:focus-visible\+\.login-check/);
assert.ok(fs.statSync('static/images/login-fleet.webp').size<250000);
function node(){
 const classes=new Set();
 return {className:'',attrs:{},children:[],events:{},value:'',type:'',disabled:false,required:false,
 classList:{toggle:(c,on)=>on?classes.add(c):classes.delete(c),contains:c=>classes.has(c),add:c=>classes.add(c)},
 setAttribute(k,v){this.attrs[k]=v},addEventListener(k,fn){this.events[k]=fn},append(...kids){this.children.push(...kids)},focus(){this.focused=true},insertBefore(n){this.children.push(n)},};
}
const form=node(),pass=node(),username=node(),toggle=node(),icon=node(),showText=node(),submit=node(),heading=node(),remember=node(),passWrap=node(),usernameWrap=node();
pass.type='password';pass.closest=()=>passWrap;username.closest=()=>usernameWrap;
toggle.querySelector=q=>q==='.ph'?icon:showText;form.querySelector=()=>submit;
const nodes={'login-form':form,'l-password':pass,'l-password-toggle':toggle,'l-username':username,'login-heading':heading,'main-remember-row':remember};
const context={window:{},queueMicrotask:fn=>fn(),document:{getElementById:id=>nodes[id],createElement:node}};vm.createContext(context);
vm.runInContext(js.slice(js.indexOf('let mainMfaPending=false'),js.indexOf('mainLoginForm.addEventListener(\'submit\'')),context);
toggle.events.click();assert.equal(pass.type,'text');assert.equal(toggle.attrs['aria-pressed'],'true');assert.equal(showText.textContent,'Hide');
context.mainMfaScreen(true);assert.equal(pass.type,'password');assert.equal(pass.disabled,true);assert.ok(passWrap.classList.contains('hidden'));assert.ok(usernameWrap.classList.contains('hidden'));assert.equal(heading.textContent,'Verify your identity');assert.equal(submit.textContent,'Verify');assert.ok(remember.classList.contains('hidden'));
context.mainMfaScreen(false);assert.equal(pass.disabled,false);assert.ok(!passWrap.classList.contains('hidden'));assert.equal(submit.textContent,'Sign in');
toggle.events.click();form.events.reset();assert.equal(pass.type,'password');
console.log('Agent login structure, optimized image, password visibility, remember control and 2FA state transitions passed');
