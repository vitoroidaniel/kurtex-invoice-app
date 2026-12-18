const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const src=fs.readFileSync('static/js/app.js','utf8');
const values={'search-from':{value:''},'search-to':{value:''},'search-unit':{value:''},'activity-from':{value:'2026-12-05'},'activity-to':{value:'2026-12-10'}};
const ctx={document:{getElementById:id=>values[id],querySelectorAll:()=>[],addEventListener:()=>{}},window:{addEventListener:()=>{}},Date,Intl,console};
vm.createContext(ctx);
vm.runInContext(src.slice(src.indexOf('function chicagoCalendarDate(){'),src.indexOf('function renderSearch(){'))+'\n'+src.slice(src.indexOf('// Desktop date fields share one calendar'),src.indexOf('// Custom selects preserve')),ctx);
vm.runInContext("chicagoCalendarDate=()=>new Date('2026-12-18T00:00:00Z'); function chicagoTodayISO(){return '2026-12-18';} let searchType='all';let currentScope='all';let user={name:'Agent'};let entries=[{unit:'198',date:'2026-12-18',type:'T',addedBy:'Agent'},{unit:'198',date:'2026-12-15',type:'R',addedBy:'Other'},{unit:'270',date:'2026-12-18',type:'T',addedBy:'Other'}];function renderSearch(){};function setSearchType(t){searchType=t;}",ctx);
assert.equal(vm.runInContext("searchRange('week').from",ctx),'2026-12-14');
assert.equal(vm.runInContext("searchRange('yesterday').from",ctx),'2026-12-17');
assert.equal(vm.runInContext("searchRange('month').from",ctx),'2026-12-01');
assert.equal(vm.runInContext("workspaceMonthDays(new Date('2024-02-01')).days",ctx),29);
assert.equal(vm.runInContext("workspaceMonthDays(new Date('2026-12-01')).offset",ctx),1);
assert.equal(vm.runInContext("workspaceDateAllowed('edit-date','2026-12-19')",ctx),false);
assert.equal(vm.runInContext("workspaceDateAllowed('edit-date','')",ctx),false);
assert.equal(vm.runInContext("workspaceDateAllowed('f-date','2026-12-19')",ctx),false);
assert.equal(vm.runInContext("workspaceDateAllowed('f-date','')",ctx),false);
assert.equal(vm.runInContext("workspaceDateAllowed('activity-from','2026-12-11')",ctx),false);
assert.equal(vm.runInContext("workspaceDateAllowed('activity-to','2026-12-04')",ctx),false);
assert.equal(vm.runInContext("workspaceDateAllowed('activity-to','2026-12-18')",ctx),true);
vm.runInContext("setSearchRange('today')",ctx);
assert.equal(values['search-from'].value,'2026-12-18');
assert.equal(vm.runInContext('getSearchResults().length',ctx),2);
assert.equal(vm.runInContext("workspaceDateAllowed('search-to','2026-12-17')",ctx),false);
values['search-unit'].value='198';
assert.equal(vm.runInContext('getSearchResults().length',ctx),1);
vm.runInContext("setSearchType('R')",ctx);
assert.equal(vm.runInContext('getSearchResults().length',ctx),0);
vm.runInContext('clearSearch()',ctx);
assert.equal(vm.runInContext('getSearchResults().length',ctx),3);
vm.runInContext("currentScope='mine'",ctx);
assert.equal(vm.runInContext('getSearchResults().length',ctx),1);
vm.runInContext("setSearchRange('yesterday')",ctx);
assert.equal(vm.runInContext('getSearchResults().length',ctx),0);
vm.runInContext('clearSearch()',ctx);
assert.equal(vm.runInContext('getSearchResults().length',ctx),3);
const html=fs.readFileSync('static/pages/app-desktop.html','utf8');
for (const id of ['f-date','search-from','search-to','edit-date','activity-from','activity-to']){
  assert.equal((html.match(new RegExp('id="'+id+'"','g'))||[]).length,1);
  assert.ok(html.includes('data-calendar-target="'+id+'"'));
}
for(const file of ['app-desktop.html','app-mobile.html']){const page=fs.readFileSync('static/pages/'+file,'utf8');assert.equal((page.match(/id="screen-list"/g)||[]).length,1);assert.ok(!page.includes('id="screen-search"'));assert.ok(!page.includes('data-screen="search"'));assert.ok(page.includes('data-scope="mine"'));}
assert.ok(!html.includes('home-recent-records'));
const home=html.slice(html.indexOf('id="screen-add"'),html.indexOf('<!-- Records with integrated search'));
const originalOrder=['id="f-date-trigger"','data-type="T"','id="f-unit"','id="f-value"','data-unit="mi"','type="submit"'];
assert.ok(home.includes('entry-classic'));
let prev=-1;
for(const marker of originalOrder){const position=home.indexOf(marker);assert.ok(position>prev,marker+' must follow the original entry order');prev=position;}
assert.ok(!home.includes('recent-records'));
assert.ok(home.includes('Save oil change'));
for(const file of ['app-base.css','app-desktop.css','admin-login.css']){
  const css=fs.readFileSync('static/css/'+file,'utf8');
  for(const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)){
    if(/:focus|aria-expanded=true/.test(rule[1]))assert.ok(!/var\(--red(?:-tint)?\)/.test(rule[2]),file+': red focus outline');
  }
}

const toolbar=html.slice(html.indexOf('class="search-panel records-toolbar"'),html.indexOf('class="search-results-head"'));
assert.ok(toolbar.includes('class="record-tabs"'));
assert.ok(toolbar.includes('class="record-date-range"'));
assert.ok(toolbar.includes('id="search-type-select"'));
assert.ok(toolbar.includes('onchange="setSearchType(this.value)"'));
assert.equal((toolbar.match(/data-search-range=/g)||[]).length,4);
assert.ok(toolbar.includes('onclick="clearSearch()"'));
// Equipment changes and reset synchronize the native value and custom display.
vm.runInContext(src.slice(src.indexOf('function setSearchType(type)'),src.indexOf('function chicagoCalendarDate()'))+';function syncWorkspaceSelect(el){el.synced=el.value;}',ctx);
values['search-type-select']={value:'all',synced:'all'};
vm.runInContext("setSearchType('R')",ctx);
assert.equal(values['search-type-select'].value,'R');
assert.equal(values['search-type-select'].synced,'R');
vm.runInContext('clearSearch()',ctx);
assert.equal(values['search-type-select'].value,'all');
assert.equal(values['search-type-select'].synced,'all');


console.log('Merged records: date presets, month lengths, constraints, filtering and reset passed');
