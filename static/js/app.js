const API_BASE = window.location.origin;
const USER_KEY = 'oillog_user_v4';
const OFFLINE_CACHE_PREFIX = 'oillog_entries_cache_v1_';
const OFFLINE_QUEUE_KEY = 'oillog_offline_queue_v1';

// Must match APP_BUILD in server.py and the ?v= on the CSS/JS links. The page
// compares it against /api/version on every load: if they differ, a newer
// deploy exists and any cached shell is thrown away automatically.
const APP_BUILD = '47';

let user = null;
let entries = [];
let currentType = 'T';
let currentUnit = 'mi';
let currentFilter = 'all';
let currentScope = 'all';
let searchType = 'all';
let searchResults = [];
let activityEntries = [];
let unitProfiles={},serviceIntervals={},unitStatusFilter='all';
let activityLimit=100,activityFilterSignature='';
let editingEntryId = null;
let syncTimer = null;

function loadUser(){ try{ return JSON.parse(localStorage.getItem(USER_KEY)) || null; }catch(e){ return null; } }
function saveUserLocal(u){ localStorage.setItem(USER_KEY, JSON.stringify(u)); }

// Keep the two shells strict: desktop browsers always use the desktop HTML,
// phones/tablets always use the mobile HTML. This also repairs old bookmarks
// to /mobile or /desktop after a user reaches the login page.
function shouldUseMobileShell(){
  const ua = navigator.userAgent.toLowerCase();
  const touchMobile = /android|iphone|ipad|ipod|windows phone|blackberry|mobile|silk|kindle|playbook|bb10/.test(ua);
  return touchMobile || window.matchMedia('(max-width: 859px)').matches;
}
function enforceDeviceShell(){
  const mobile = shouldUseMobileShell();
  const path = window.location.pathname;
  const onMobile = path === '/mobile' || document.getElementById('app')?.dataset.layout === 'mobile';
  const onDesktop = path === '/desktop' || document.getElementById('app')?.dataset.layout === 'desktop';
  if(mobile && onDesktop){ window.location.replace('/mobile'); return false; }
  if(!mobile && onMobile){ window.location.replace('/desktop'); return false; }
  return true;
}
function icons(){ /* Phosphor webfont — icons are pure CSS, nothing to re-render */ }

const chicagoTimeFormat=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',hour:'numeric',minute:'2-digit',hour12:true});
const chicagoDateFormat=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',month:'long',day:'numeric'});
const chicagoWeekdayFormat=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',weekday:'long'});
function updateChicagoClock(){
  const now=new Date(),parts=chicagoTimeFormat.formatToParts(now);
  const time=parts.filter(p=>['hour','minute','literal'].includes(p.type)).map(p=>p.value).join('').trim();
  const period=parts.find(p=>p.type==='dayPeriod')?.value||'';
  const clock=document.getElementById('chicago-time'),ampm=document.getElementById('chicago-period'),date=document.getElementById('chicago-date');
  if(clock&&clock.textContent!==time)clock.textContent=time;
  if(ampm&&ampm.textContent!==period)ampm.textContent=period;
  const label=chicagoDateFormat.format(now);if(date&&date.textContent!==label)date.textContent=label;
  const weekday=document.getElementById('chicago-weekday');if(weekday){const value=chicagoWeekdayFormat.format(now);if(weekday.textContent!==value)weekday.textContent=value;}
}
updateChicagoClock();
setInterval(updateChicagoClock, 10000);
installOfflineListeners();

function toast(msg,kind='info'){
  const t=document.getElementById('toast');if(!t)return;
  const symbol=document.createElement('span');symbol.className='ph ph-'+({success:'check-circle',error:'warning-circle',pending:'cloud-arrow-up',info:'info'}[kind]||'info');symbol.setAttribute('aria-hidden','true');
  const label=document.createElement('span');label.textContent=msg;
  t.replaceChildren(symbol,label);t.dataset.kind=kind;t.classList.add('show');
  clearTimeout(window._t);window._t=setTimeout(()=>t.classList.remove('show'),kind==='error'?6500:4500);
}
function entryFeedback(message='',kind='success'){
  const box=document.getElementById('entry-feedback');if(!box)return;
  box.dataset.kind=kind;box.textContent=message;delete box.dataset.pendingId;
}
function setSaveButton(button,busy){
  if(!button)return;button.disabled=busy;button.setAttribute('aria-busy',String(busy));
  button.innerHTML=busy?'<span class="ph ph-circle-notch save-spinner" aria-hidden="true"></span> Saving…':'<span class="ph ph-check" aria-hidden="true"></span> Save oil change';
}
function escapeHtml(s){return String(s??'').replace(/[&<>"']/g,c=>'&'+({'&':'amp;','<':'lt;','>':'gt;','"':'quot;',"'":'#39;'}[c]));}

// ── Offline-first storage ─────────────────────────────────────────────────
function userCacheKey(){ return OFFLINE_CACHE_PREFIX + (user?.id || user?.username || 'guest'); }
function readCachedEntries(){
  try { return JSON.parse(localStorage.getItem(userCacheKey()) || '[]'); } catch(e){ return []; }
}
function writeCachedEntries(){
  if(!user) return;
  try { localStorage.setItem(userCacheKey(), JSON.stringify(entries)); } catch(e) {}
}
function userQueueKey(){ return OFFLINE_QUEUE_KEY + '_' + (user?.id || user?.username || 'guest'); }
function readOfflineQueue(){
  try { return JSON.parse(localStorage.getItem(userQueueKey()) || '[]'); } catch(e){ return []; }
}
function writeOfflineQueue(q){ try { localStorage.setItem(userQueueKey(), JSON.stringify(q)); } catch(e) {} updateSyncIndicator(); }
function queueEntry(entry){
  const q = readOfflineQueue();
  if(!q.some(e => e.id === entry.id)){ q.push(entry); writeOfflineQueue(q); }
}
function removeQueuedEntry(id){ writeOfflineQueue(readOfflineQueue().filter(e => e.id !== id)); }
function mergeEntries(serverEntries, queued){
  const map = new Map();
  (serverEntries || []).forEach(e => map.set(String(e.id), e));
  (queued || []).forEach(e => { if(!map.has(String(e.id))) map.set(String(e.id), e); });
  return Array.from(map.values());
}
function updateSyncIndicator(forceOffline=false){
  const pill = document.getElementById('sync-pill'), label = document.getElementById('sync-label');
  if(!pill || !label) return;
  const queue=readOfflineQueue(),q=queue.length;
  const offline = forceOffline || !navigator.onLine;
  const needsReview=queue.filter(e=>e.syncError).length;
  pill.classList.toggle('hidden',!offline&&!q);
  pill.classList.toggle('offline', offline);
  pill.classList.toggle('syncing', !offline && q>0);
  label.textContent = needsReview ? needsReview+' pending review' : offline ? (!navigator.onLine ? (q ? `Offline · ${q} waiting` : 'Offline') : 'Connection interrupted') : (q ? `Syncing · ${q}` : '');
}
async function flushOfflineQueue(){
  if(!navigator.onLine || !user) { updateSyncIndicator(true); return; }
  let q = readOfflineQueue();
  if(!q.length){ updateSyncIndicator(); return; }
  updateSyncIndicator();
  for(const entry of [...q]){
    if(entry.syncError)continue;
    try {
      const res = await api('POST','/api/entries',entry);
      if(res && res.id) removeQueuedEntry(entry.id);
    } catch(err){
      if(['unauthorized','account_changed'].includes(err.message)){void handleSessionLoss();return;}
      if(['duplicate_record','invalid_record','invalid_equipment','invalid_unit','invalid_date','invalid_reading'].includes(err.message)){const pending=readOfflineQueue();const row=pending.find(x=>x.id===entry.id);if(row){row.syncError=err.message;writeOfflineQueue(pending);}continue;}
      updateSyncIndicator(!navigator.onLine);
      return;
    }
  }
  updateSyncIndicator();
}
function installOfflineListeners(){
  window.addEventListener('online', ()=>{updateSyncIndicator();void doSync();});
  window.addEventListener('offline', ()=>updateSyncIndicator(true));
  updateSyncIndicator();
}

// ── API ────────────────────────────────────────────────────────────────────
async function api(method, path, body){
  const opts = { method, headers: {'Content-Type':'application/json'} };
  if(path.startsWith('/api/')&&user?.username)opts.headers['X-OILLOG-Account']=encodeURIComponent(user.username);
  opts.credentials = 'include';
  opts.cache = 'no-store';
  if(method === 'GET' && path === '/auth/status') path += '?fresh=' + Date.now() + '-' + Math.random().toString(36).slice(2);
  if(body) opts.body = JSON.stringify(body);
  const res = await fetch(API_BASE + path, opts);
  const data = await res.json();
  if(!res.ok) throw new Error(data.error || 'API error');
  return data;
}

// ── Login ──────────────────────────────────────────────────────────────────
const LOGIN_ERROR_MESSAGES = {
  missing_fields: 'Enter your username and password.',
  invalid_credentials: 'Incorrect username or password.',
  network_error: 'Could not reach the server. Try again.',
  forbidden_role: 'This account cannot sign in here. Use an agent account.',
  invalid_code: 'Invalid or already used code.',
  saved_session_expired: 'This remembered session has expired. Sign in again.',
  challenge_expired: 'Verification expired. Sign in again.',
  rate_limited: 'Too many attempts. Try again in a few minutes.',
};
function showLoginError(code, raw){
  const box = document.getElementById('login-error');
  if(!box) return;
  box.textContent = LOGIN_ERROR_MESSAGES[code] || (raw || 'Login failed. Try again.');
  box.classList.remove('hidden');
}
function clearLoginError(){
  const box = document.getElementById('login-error');
  if(box){ box.classList.add('hidden'); box.textContent=''; }
}

let mainMfaPending=false;
const mainLoginForm=document.getElementById('login-form');
window.oillogAuthReady=false;
const rememberPreference=document.getElementById('l-remember');
function restoreRememberPreference(){try{if(rememberPreference)rememberPreference.checked=localStorage.getItem('oillog_remember_preference')==='yes';}catch(e){}}
restoreRememberPreference();
rememberPreference?.addEventListener('change',()=>{try{localStorage.setItem('oillog_remember_preference',rememberPreference.checked?'yes':'no');}catch(e){}});
const mainPassword=document.getElementById('l-password');
const mainPasswordToggle=document.getElementById('l-password-toggle');
function setPasswordVisibility(visible){
  mainPassword.type=visible?'text':'password';
  if(!mainPasswordToggle)return;
  const label=visible?'Hide password':'Show password';
  mainPasswordToggle.setAttribute('aria-label',label);
  mainPasswordToggle.setAttribute('aria-pressed',String(visible));
  mainPasswordToggle.title=label;
  mainPasswordToggle.querySelector('.ph').className='ph ph-eye'+(visible?'-slash':'');
  mainPasswordToggle.querySelector('.password-toggle-text').textContent=visible?'Hide':'Show';
}
mainPasswordToggle?.addEventListener('click',()=>setPasswordVisibility(mainPassword.type==='password'));
mainLoginForm.addEventListener('reset',()=>{setPasswordVisibility(false);queueMicrotask(restoreRememberPreference);});
const mainMfaField=document.createElement('input');
mainMfaField.id='l-mfa-code';mainMfaField.placeholder='Enter your code';
mainMfaField.autocomplete='one-time-code';mainMfaField.disabled=true;
mainMfaField.setAttribute('aria-label','Authenticator or recovery code');
const mainMfaGroup=document.createElement('div');mainMfaGroup.className='login-field hidden';
const mainMfaLabel=document.createElement('label');mainMfaLabel.htmlFor=mainMfaField.id;mainMfaLabel.textContent='Authenticator or recovery code';
mainMfaGroup.append(mainMfaLabel,mainMfaField);
const mainMfaBack=document.createElement('button');
mainMfaBack.type='button'; mainMfaBack.className='btn login-mfa-back hidden'; mainMfaBack.textContent='Back to sign in';
const mainLoginSubmit=mainLoginForm.querySelector('button[type=submit]');
mainLoginForm.insertBefore(mainMfaGroup,mainLoginSubmit);
mainLoginForm.append(mainMfaBack);
function mainMfaScreen(active){
  mainMfaPending=active;
  if(active)document.getElementById('saved-account-picker')?.classList.add('hidden');
  setPasswordVisibility(false);
  for(const id of ['l-username','l-password']){
    const f=document.getElementById(id);(f.closest('.login-field')||f).classList.toggle('hidden',active);f.required=!active;f.disabled=active;
  }
  mainMfaGroup.classList.toggle('hidden',!active);mainMfaField.required=active;mainMfaField.disabled=!active;
  mainMfaBack.classList.toggle('hidden',!active);
  document.getElementById('main-remember-row')?.classList.toggle('hidden',active);
  mainLoginSubmit.textContent=active?'Verify':'Sign in';
  const heading=document.getElementById('login-heading');if(heading)heading.textContent=active?'Verify your identity':'Sign in';
  mainMfaField.value='';
  if(active)mainMfaField.focus();
}
mainMfaBack.onclick=async()=>{mainMfaBack.disabled=true;try{await api('POST','/auth/accounts/cancel-challenge');mainMfaScreen(false);clearLoginError();document.dispatchEvent(new CustomEvent('oillog-auth-ready'));}catch(e){showLoginError('network_error');}finally{mainMfaBack.disabled=false;}};
mainLoginForm.addEventListener('submit', async function(e){
  e.preventDefault();
  if(!enforceDeviceShell()||mainLoginSubmit.disabled||window.oillogChoosingAccount) return;
  clearLoginError();
  const username = document.getElementById('l-username').value.trim();
  const password = document.getElementById('l-password').value;
  if(!mainMfaPending&&(!username || !password)){ showLoginError('missing_fields'); return; }
  mainLoginSubmit.disabled=true;
  try {
    const res=mainMfaPending?await api('POST','/auth/mfa',{code:mainMfaField.value}):await api('POST','/auth/password',{username,password,remember:document.getElementById('l-remember')?.checked===true});
    if(res.mfa_required){document.getElementById('l-password').value='';mainMfaScreen(true);return;}
    if(res.ok && res.user){
      try{localStorage.setItem('oillog_remember_preference',res.remembered?'yes':'no');}catch(e){}
      const su=res.user;
      user={method:'password',id:su.id,name:su.first_name||su.username||username,username:su.username||username,role:su.role||'agent'};
      mainMfaScreen(false);mainLoginForm.reset();saveUserLocal(user);
      if(!enforceDeviceShell())return;
      await enterApp();
    }else showLoginError(res.error||'invalid_credentials');
  }catch(err){if(err.message==='challenge_expired'){mainMfaScreen(false);document.dispatchEvent(new CustomEvent('oillog-auth-ready'));}showLoginError(LOGIN_ERROR_MESSAGES[err.message]?err.message:'network_error');}
  finally{mainLoginSubmit.disabled=false;}
});

function isDesktop(){ const a=document.getElementById('app'); return a && a.dataset.layout === 'desktop'; }

// Toggle the authenticated chrome of whichever layout is loaded.
function setAuthed(on){
  document.body.classList.toggle('is-authed', !!on);
  const nav = document.getElementById('bottomnav');
  if(nav) nav.classList.toggle('hidden', !on);
  document.dispatchEvent(new CustomEvent('oillog-auth',{detail:on}));
}

async function switchAccount(){
  if(!navigator.onLine){toast('Connect to the internet to switch accounts');return;}
  stopSync();
  try{await api('POST','/auth/accounts/leave');localStorage.removeItem(USER_KEY);location.reload();}
  catch(e){startSync();toast('Could not open account chooser. Try again.');}
}
async function logout(){
  const action=await oilDialog({title:'Leave this account?',alternate:'Switch account',confirm:'Sign out & forget',danger:true,variant:'account-exit'});
  if(action==='alternate'){await switchAccount();return;}
  if(action!=='confirm')return;
  stopSync();
  try{await api('POST','/auth/logout');localStorage.removeItem(USER_KEY);location.reload();}
  catch(e){startSync();toast('Could not sign out. Try again.');}
}

function forceRelogin(msg){
  entryFeedback();activityLoaded=false;lastActivityRender=null;activityEntries=[];lastUnitsRender=null;
  // Server session is gone (expired / secret changed / cookie dropped) —
  // clear the stale local user and return to the login screen.
  localStorage.removeItem(USER_KEY); user = null;
  stopSync();
  setAuthed(false);
  mainMfaScreen(false);document.getElementById('login-form').reset();
  showScreen('login');
  toast(msg || 'Session expired — please sign in again');
}

const ADMIN_ROLES = ['developer', 'super_admin'];
async function wipeAll(){
  const count = getVisibleList().length;
  if(!await oilConfirm('This will permanently delete all oil change records for the team. Records in current view: '+count+'.',{title:'Delete all records',confirm:'Continue',danger:true})) return;
  if(!await oilConfirm('This cannot be undone.',{title:'Confirm permanent deletion',confirm:'Delete all',danger:true})) return;
  try{
    await api('DELETE', '/api/entries');
    entries = [];
    renderList();
    toast('All records deleted');
  } catch(err){
    if(err.message === 'unauthorized'){ forceRelogin(); }
    else if(err.message === 'forbidden_role'){ toast('Only admins can wipe records'); }
    else toast('Error: ' + (err.message || 'could not delete'));
  }
}

// ── Sync ───────────────────────────────────────────────────────────────────
let syncInFlight=null, syncEpoch=0, workspaceWrites=0;
function beginWorkspaceWrite(){workspaceWrites++;syncEpoch++;}
function endWorkspaceWrite(){workspaceWrites=Math.max(0,workspaceWrites-1);syncEpoch++;if(!workspaceWrites&&user&&navigator.onLine)void doSync();}
function refreshWorkspace(){
  document.dispatchEvent(new CustomEvent('oillog-sync'));
  if(document.getElementById('screen-list')?.classList.contains('active'))renderList();
  if(document.getElementById('screen-units')?.classList.contains('active'))renderUnitsPage();
  if(document.getElementById('screen-settings')?.classList.contains('active'))setCount('settings-total',entries.filter(e=>e.addedBy===user?.name).length);
}
function startSync(){
  stopSync();
  syncTimer=setInterval(()=>{if(!document.hidden)void doSync();},5000);
}
function stopSync(){
  if(syncTimer){clearInterval(syncTimer);syncTimer=null;}
  syncEpoch++;
}
async function doSync(){
  if(!user||!navigator.onLine){updateSyncIndicator(true);return;}
  if(workspaceWrites)return;
  if(syncInFlight){
    const previous=syncInFlight;await previous;
    if(!user||workspaceWrites)return;
    if(previous.epoch===syncEpoch)return;
    return doSync();
  }
  const epoch=syncEpoch,owner=user;
  const task=(async()=>{
    try{
      await flushOfflineQueue();
      if(epoch!==syncEpoch||owner!==user||workspaceWrites)return;
      const data=await api('GET','/api/sync');
      if(epoch!==syncEpoch||owner!==user||workspaceWrites)return;
      const next=mergeEntries(data.entries||[],readOfflineQueue()),profiles=data.units&&!Array.isArray(data.units)?data.units:{},intervals=data.settings||{};
      const changed=JSON.stringify([entries,unitProfiles,serviceIntervals])!==JSON.stringify([next,profiles,intervals]);
      entries=next;unitProfiles=profiles;serviceIntervals=intervals;
      const feedback=document.getElementById('entry-feedback'),pendingId=feedback?.dataset.pendingId;
      if(pendingId){const waiting=readOfflineQueue().find(row=>String(row.id)===pendingId),confirmed=next.find(row=>String(row.id)===pendingId);if(waiting?.syncError){entryFeedback('Unit #'+waiting.unit+' · Needs review in Records','error');}else if(!waiting&&confirmed){entryFeedback('Unit #'+confirmed.unit+' · Oil change synced','success');}}
      if(changed)writeCachedEntries();
      updateSyncIndicator();
      refreshWorkspace();
      if(document.getElementById('screen-activity')?.classList.contains('active'))void loadActivity(true);
    }catch(e){if(epoch===syncEpoch&&owner===user){if(['unauthorized','account_changed'].includes(e.message))void handleSessionLoss();else updateSyncIndicator(true);}}
  })();
  task.epoch=epoch;syncInFlight=task;
  try{await task;}finally{if(syncInFlight===task)syncInFlight=null;}
}
async function fetchAllEntries(){await doSync();return entries;}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&user)void doSync();});

// ── Enter app ──────────────────────────────────────────────────────────────
async function enterApp(){
  const chipNames = document.querySelectorAll('.userchip-name');
  if(user && user.photo_url) {
    chipNames.forEach(n => { n.textContent = user.name; });
  } else {
    chipNames.forEach(n => { n.textContent = user ? user.name : '—'; });
  }
  document.getElementById('s-name').value = user ? user.name : '';
  document.getElementById('settings-login-method').textContent = user ? 'Username and password' : '—';
  const usernameEl=document.getElementById('settings-username');if(usernameEl)usernameEl.textContent=user?.username||'—';
  const settingsRole=document.getElementById('settings-role');if(settingsRole)settingsRole.textContent=user?.role==='agent'?'Agent':'—';
  setAuthed(true);
  const roleEl = document.getElementById('side-role');
  if(roleEl) roleEl.textContent = user && user.role ? user.role.replace(/_/g,' ') : 'Agent';
  const wipeBtn = document.getElementById('wipe-btn');
  if(wipeBtn) wipeBtn.classList.toggle('hidden', !user || !ADMIN_ROLES.includes(user.role));
  const chicagoDate = new Intl.DateTimeFormat('en-CA', {timeZone:'America/Chicago', year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date());
  document.getElementById('f-date').value = chicagoDate;
  const fDateDisp = document.getElementById('f-date-display');
  if(fDateDisp){
    const d = new Date(chicagoDate + 'T00:00:00');
    fDateDisp.textContent = d.toLocaleDateString('en-US',{weekday:'short',day:'2-digit',month:'short',year:'numeric'});
    fDateDisp.classList.remove('placeholder');
  }
  updateWorkspaceDateLabels();
  updateProfileInitials();
  updateChicagoClock();
  showScreen('add');
  entries = readCachedEntries();
  writeCachedEntries();
  updateSyncIndicator();
  entries = await fetchAllEntries();
  startSync();
  icons();
}

// Screen titles for the desktop header (mobile keeps its own in-screen topbars).
const SCREEN_META = {
  add:      { title:'New oil change',  sub:'Record the service details from your shop invoice.' },
  list:     { title:'Records', sub:'Find and manage oil change records.' },
  units: {title:'Units',sub:'Service status by equipment.'},
  maintenance: {title:'Maintenance',sub:'Plan and track upcoming service.'},
  reports: {title:'Reports',sub:'Review oil change statistics.'},
  activity: { title:'Activity',        sub:'Recent changes made in OILLOG.' },
  settings: { title:'Settings',        sub:'Your profile and workspace details.' },
  login:    { title:'Sign in',         sub:'' },
};

// Cached and live results update in place without fading the entire list.
function loadingRows(count=4){
  return '<div class="loading-placeholder" role="status" aria-label="Loading">'+Array.from({length:count},()=>'<div class="loading-row" aria-hidden="true"><span class="loading-bar"></span><span class="loading-bar"></span><span class="loading-bar"></span><span class="loading-bar"></span></div>').join('')+'</div>';
}
function showScreen(name){
  if(name==='search')name='list';
  if(isDesktop()&&!document.getElementById('edit-record-overlay')?.classList.contains('hidden'))closeEditModal();
  closeWorkspaceCalendar(false);
  closeWorkspaceSelect(false);
  const target=document.getElementById('screen-'+name);
  if(!target)return;
  const changed=!target.classList.contains('active');
  if(!changed)return;
  document.querySelectorAll('.screen').forEach(s=>s.classList.remove('active','screen-enter'));
  target.classList.add('active');
  if(changed&&name!=='login'){target.classList.add('screen-enter');target.addEventListener('animationend',()=>target.classList.remove('screen-enter'),{once:true});}
  if(isDesktop())document.querySelector('.content')?.scrollTo(0,0);
  document.querySelectorAll('.navbtn').forEach(b=>{const active=b.dataset.screen===name;b.classList.toggle('active',active);if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
  document.querySelectorAll('.side-navbtn').forEach(b=>{const active=b.dataset.screen===name;b.classList.toggle('active',active);if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
  // Desktop header reflects the active screen
  const meta = SCREEN_META[name];
  const headTitle = document.getElementById('head-title');
  if(meta && headTitle){
    headTitle.textContent = meta.title;
    const sub=document.getElementById('head-sub');if(sub)sub.textContent=meta.sub;
    const icon=document.getElementById('head-icon');if(icon)icon.className='ph ph-'+({add:'plus-circle',list:'list',units:'truck',maintenance:'calendar-check',reports:'chart-bar',search:'magnifying-glass',activity:'clock-counter-clockwise',settings:'gear-six'}[name]||'squares-four')+' header-section-icon';
  }
  if(name==='list'){renderList();void doSync();}
  if(name==='units'){renderUnitsPage();void doSync();}
  if(['maintenance','reports'].includes(name)){window.renderPlanningScreen?.(name);void doSync();}
  if(name==='activity'){ activityLimit=100;loadActivity(); }
  updateListQuickActions(name);
  if(name==='settings') renderSettings();
  document.dispatchEvent(new CustomEvent('oillog-screen',{detail:name}));
}

function updateListQuickActions(name){
  const visible=name==='list';
  // Download / Share are mobile-only quick actions in the bottom navigation.
  const mobileDownload=document.getElementById('mobile-download-action');
  const mobileShare=document.getElementById('mobile-share-action');
  if(mobileDownload) mobileDownload.classList.toggle('hidden', !visible);
  if(mobileShare) mobileShare.classList.toggle('hidden', !visible);
}

function resetAddForm(){
  editingEntryId=null;
  const btn=document.querySelector('#screen-add .add-record-btn');
  if(btn) btn.innerHTML='<span class="ph ph-plus"></span> Add record';
  const title=document.getElementById('head-title');
  const sub=document.getElementById('head-sub');
  if(title && document.getElementById('screen-add')?.classList.contains('active')){ title.textContent='New oil change'; if(sub)sub.textContent='Record the service details from your shop invoice.'; }
}

let editSaving=false;
function editEntry(id){
  if(editSaving)return;
  const e=entries.find(x=>String(x.id)===String(id));
  if(!e) return;
  if(!navigator.onLine){ toast('Connect to the internet to edit a saved record'); return; }
  editingEntryId=e.id;
  const overlay=document.getElementById('edit-record-overlay');
  if(!overlay) return;
  editReturnFocus=isDesktop()?document.activeElement:null;
  document.getElementById('edit-date').value=e.date||'';
  updateWorkspaceDateLabels();
  setEditType(e.type||'T');
  document.getElementById('edit-unit').value=e.unit||'';
  document.getElementById('edit-value').value=e.value ?? '';
  overlay.classList.remove('hidden');
  if(isDesktop())positionEditWindow();
  setTimeout(()=>document.getElementById('edit-unit')?.focus(),50);
}

function setEditType(type){
  const value=type==='R'?'R':'T';
  const input=document.getElementById('edit-type');
  if(input) input.value=value;
  document.querySelectorAll('.edit-type-chip').forEach(btn=>{const active=btn.dataset.editType===value;btn.classList.toggle('active',active);btn.setAttribute('aria-pressed',String(active));});
}

function closeEditModal(event){
  if(editSaving)return;
  if(event && event.target!==event.currentTarget) return;
  const overlay=document.getElementById('edit-record-overlay');
  closeWorkspaceCalendar(false);
  if(overlay) overlay.classList.add('hidden');
  editingEntryId=null;
  if(editReturnFocus?.isConnected)editReturnFocus.focus({preventScroll:true});
  editReturnFocus=null;
}

async function saveEditModal(event){
  event.preventDefault();
  if(!editingEntryId||editSaving) return;
  const old=entries.find(x=>String(x.id)===String(editingEntryId));
  if(!old) return;
  if(!navigator.onLine){ toast('Connect to the internet to save changes'); return; }
  const date=document.getElementById('edit-date').value;
  const type=document.getElementById('edit-type').value;
  const unit=document.getElementById('edit-unit').value.trim();
  const valueRaw=document.getElementById('edit-value').value.trim();
  const value=Number(valueRaw);
  if(!date){ toast('⚠ Select a date'); return; }
  if(date>chicagoTodayISO()){ toast('⚠ Date cannot be in the future'); return; }
  if(!unit){ toast('⚠ Enter a unit number'); return; }
  if(!valueRaw || !Number.isFinite(value) || value<0 || !Number.isInteger(value) || value>1000000000){ toast('Enter a valid whole-number mileage / engine hours value'); return; }
  const updated={...old,date,type,unit,unitOfValue:type===old.type?old.unitOfValue:(type==='R'?'hr':'mi'),value:String(value),editedAt:Date.now()};
  const id=editingEntryId;editSaving=true;beginWorkspaceWrite();
  const submit=event.currentTarget.querySelector('button[type=submit]');if(submit)submit.disabled=true;
  try{
    let result;try{result=await api('PUT','/api/entries/'+encodeURIComponent(id),updated);}catch(err){if(err.message!=='duplicate_record')throw err;if(!await oilConfirm('A matching oil change already exists.',{title:'Possible duplicate',confirm:'Save anyway'}))return;result=await api('PUT','/api/entries/'+encodeURIComponent(id),{...updated,confirmDuplicate:true});}
    entries=entries.map(x=>String(x.id)===String(id)?result:x);
    writeCachedEntries();
    editSaving=false;closeEditModal();
    renderList();
    refreshWorkspace();toast('Unit #'+unit+' updated','success');
  }catch(err){ toast(navigator.onLine ? 'Error saving changes' : 'Offline — changes not saved'); }finally{editSaving=false;if(submit)submit.disabled=false;endWorkspaceWrite();}
}

function selectType(t){
  currentType = t;
  document.querySelectorAll('.chip[data-type]').forEach(c=>{const active=c.dataset.type===t;c.classList.toggle('active',active);if(c.tagName==='BUTTON')c.setAttribute('aria-pressed',String(active));});
  selectUnit(t === 'R' ? 'hr' : 'mi');
}
function selectUnit(u){
  currentUnit = u;
  document.querySelectorAll('.chip[data-unit]').forEach(c=>{const active=c.dataset.unit===u;c.classList.toggle('active',active);if(c.tagName==='BUTTON')c.setAttribute('aria-pressed',String(active));});
  document.getElementById('f-value-label').innerHTML = (u==='hr' ? '<i class="ph ph-clock"></i>Engine hours' : '<i class="ph ph-pulse"></i>Mileage');
  document.getElementById('f-value').placeholder = u === 'hr' ? 'ex. 20205' : 'ex. 304670';
  icons();
}

// ── Single ADD action ──────────────────────────────────────────────────────
// Opens the add form. Saving is handled by the central form button.
function addOrSave(){
  if(document.getElementById('screen-add').classList.contains('active')){
    const form = document.getElementById('entry-form');
    if(form.requestSubmit) form.requestSubmit();
    else form.dispatchEvent(new Event('submit', {cancelable:true}));
  } else {
    showScreen('add');
  }
}

function sameOilChange(a,b){
  return String(a.unit||'').trim().toLowerCase()===String(b.unit||'').trim().toLowerCase()&&a.type===b.type&&a.date===b.date&&a.unitOfValue===b.unitOfValue&&Number(a.value)===Number(b.value);
}

// ── Submit form ────────────────────────────────────────────────────────────
document.getElementById('entry-form').addEventListener('submit', async function(e){
  e.preventDefault();
  const submit=e.currentTarget.querySelector('button[type=submit]');
  if(submit?.disabled)return;
  const dateField = document.getElementById('f-date');
  const unit = document.getElementById('f-unit').value.trim();
  const valueRaw = document.getElementById('f-value').value.trim();
  const value = Number(valueRaw);
  if(!dateField.value){ toast('⚠ Select the oil change date first'); if(isDesktop())openWorkspaceCalendar(document.getElementById('f-date-trigger'));else openDatePicker(); return; }
  if(!unit){ toast('⚠ Enter a unit number'); document.getElementById('f-unit').focus(); return; }
  if(!valueRaw || !Number.isFinite(value) || value < 0){ toast('⚠ Enter a valid mileage / engine hours value'); document.getElementById('f-value').focus(); return; }
  if(dateField.value > chicagoTodayISO()){ toast('⚠ Date cannot be in the future'); return; }


  if(value>1000000000||!Number.isInteger(value)||unit.length>64){toast('Enter a valid whole-number reading and unit number');return;}
  const now=Date.now();
  const entry={id:now+'_'+Math.random().toString(36).slice(2,8),date:dateField.value,type:currentType,unit,unitOfValue:currentUnit,value:String(value),addedBy:user?user.name:'Unknown',sent:false,createdAt:now};
  setSaveButton(submit,true);entryFeedback('Saving oil change…','pending');beginWorkspaceWrite();
  let saved=false;
  try{
  if(entries.some(row=>sameOilChange(row,entry))){
    if(!await oilConfirm('A record with this unit, date and reading already exists.',{title:'Possible duplicate',confirm:'Save anyway'})){entryFeedback();return;}
    entry.confirmDuplicate=true;
  }
    if(navigator.onLine){
      try{
        let result;
        try{result=await api('POST','/api/entries',entry);}
        catch(err){if(err.message!=='duplicate_record')throw err;if(!await oilConfirm('Another matching oil change exists.',{title:'Possible duplicate',confirm:'Save anyway'})){entryFeedback();return;}entry.confirmDuplicate=true;result=await api('POST','/api/entries',entry);}
        entries=mergeEntries([result],entries);saved=true;
      }catch(err){
        if(['unauthorized','account_changed'].includes(err.message)){entryFeedback('Your account changed. Reconnecting…','error');void handleSessionLoss();return;}
        if(['invalid_record','invalid_equipment','invalid_unit','invalid_date','invalid_reading','duplicate_record'].includes(err.message)){entryFeedback('Record not saved: '+err.message.replaceAll('_',' '),'error');return;}
        queueEntry(entry);entries=mergeEntries([entry],entries);
      }
    }else{queueEntry(entry);entries=mergeEntries([entry],entries);}
    writeCachedEntries();
    document.getElementById('f-unit').value='';document.getElementById('f-value').value='';document.getElementById('f-unit').focus();updateSyncIndicator();
    const message=saved?'Unit #'+unit+' · Oil change saved':'Unit #'+unit+' · Saved on this device, waiting to sync';
    entryFeedback(message,saved?'success':'pending');if(!saved){const feedback=document.getElementById('entry-feedback');if(feedback)feedback.dataset.pendingId=String(entry.id);}refreshWorkspace();toast(message,saved?'success':'pending');
  }finally{setSaveButton(submit,false);endWorkspaceWrite();}

});

document.getElementById('entry-form').addEventListener('input',()=>entryFeedback());

function chicagoTodayISO(){
  return new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
}

function setFilter(f){
  currentFilter = f;
  document.querySelectorAll('.filter-pill[data-filter]').forEach(p=>p.classList.toggle('active', p.dataset.filter===f));
  renderList();
}
function setScope(s){
  currentScope = s;
  updateRecordScope();
  renderList();
}

function updateRecordScope(){
  document.querySelectorAll('[data-scope]').forEach(p=>{const active=p.dataset.scope===currentScope;p.classList.toggle('active',active);if(p.tagName==='BUTTON')p.setAttribute('aria-pressed',String(active));});
}
function typeIcon(t){ return t==='T' ? 'truck' : 'wind'; }
function unitSuffix(u){ return u==='hr' ? 'hrs' : 'mi'; }
function typeLabel(t){ return t==='T' ? 'Truck' : 'Reefer'; }

let lastRecordRender=null;
async function resolvePendingOilChange(id){
  const item=readOfflineQueue().find(row=>String(row.id)===String(id));
  if(!item)return;
  if(item.syncError==='duplicate_record'){
    if(!await oilConfirm('A matching oil change exists. Save this queued record anyway?',{title:'Possible duplicate',confirm:'Save anyway'}))return;
    item.confirmDuplicate=true;delete item.syncError;
    const queued=readOfflineQueue().map(row=>row.id===item.id?item:row);writeOfflineQueue(queued);
    await doSync();renderList();return;
  }
  toast('Invalid queued record. Use Delete to discard the local draft and enter a corrected record.');
}
function pendingReviewButton(id){
  const item=readOfflineQueue().find(row=>String(row.id)===String(id)&&row.syncError);
  return item?`<button type="button" class="pending-review" data-id="${escapeHtml(id)}" onclick="resolvePendingOilChange(this.dataset.id)">Review</button>`:'';
}
function renderList(){
  const container=document.getElementById('search-results')||document.getElementById('list-container');
  if(!container)return;
  const merged=Boolean(document.getElementById('search-unit'));
  const filtered=getVisibleList().sort((a,b)=>b.date.localeCompare(a.date)||(b.createdAt||0)-(a.createdAt||0));
  if(merged){
    updateWorkspaceDateLabels();updateRecordScope();
    searchResults=filtered;
    setCount('search-count',filtered.length);
    setCount('search-units',new Set(filtered.map(e=>String(e.unit||'').toLowerCase())).size);
    setCount('search-trucks',filtered.filter(e=>e.type==='T').length);
    setCount('search-reefers',filtered.filter(e=>e.type==='R').length);
  }else{
    setCount('sum-count',filtered.length);
    setCount('sum-trucks',filtered.filter(e=>e.type==='T').length);
    setCount('sum-reefers',filtered.filter(e=>e.type==='R').length);
  }
  // Background sync should not replace identical rows or steal focus.
  const sig=JSON.stringify(filtered)+JSON.stringify(readOfflineQueue().map(row=>[row.id,row.syncError]));
  if(lastRecordRender===sig&&container.firstChild)return;
  lastRecordRender=sig;
  if(filtered.length===0){
    container.innerHTML = isDesktop()
      ? `<div class="table-empty"><span class="ph ph-tray"></span><p>No matching records.<br>Change your filters or add an oil change.</p></div>`
      : `<div class="empty-state"><span class="ph ph-tray"></span><p>No matching records.<br>Change your filters or add an oil change.</p></div>`;
    return;
  }
  if(isDesktop()){ renderTable(container, filtered); return; }

  const groups = {};
  filtered.forEach(e => { (groups[e.date] = groups[e.date]||[]).push(e); });
  const dates = Object.keys(groups).sort().reverse();

  container.innerHTML = dates.map(date => `
    <div class="day-group">
      <div class="day-label">${formatDate(date)}</div>
      ${groups[date].map(e => `
        <div class="entry">
          <div class="type-badge"><span class="ph ph-${typeIcon(e.type)}"></span></div>
          <div class="info">
            <button class="unit-num unit-history-link" type="button" data-unit="${escapeHtml(String(e.unit||''))}" data-equipment="${escapeHtml(e.type||'')}" onclick="showUnitHistory(this.dataset.unit,this.dataset.equipment)">#${escapeHtml(e.unit)}</button>
            <div class="meta">${typeLabel(e.type)} · ${escapeHtml(e.addedBy)} · added ${formatAddedAt(e.createdAt)}</div>
          </div>
          <div class="value">${Number(e.value).toLocaleString('en-US')}<small>${unitSuffix(e.unitOfValue)}</small></div>
          ${pendingReviewButton(e.id)}<button class="edit-mini" data-record-id="${escapeHtml(String(e.id))}" onclick="editEntry(this.dataset.recordId)" title="Edit"><span class="ph ph-pencil-simple"></span></button>
          <button class="del" data-record-id="${escapeHtml(String(e.id))}" onclick="deleteEntry(this.dataset.recordId)"><span class="ph ph-x"></span></button>
        </div>
      `).join('')}
    </div>
  `).join('');
}

function setCount(id, n){ const el = document.getElementById(id); if(el&&el.textContent!==String(n)) el.textContent = n; }

// Desktop: a real data table instead of cards.
function renderTable(container, filtered){
  const markup = `
    <div class="table-wrap">
      <table class="data">
        <thead>
          <tr>
            <th>Date</th>
            <th>Type</th>
            <th>Unit</th>
            <th class="num">Reading</th>
            <th>Added by</th>
            <th>Logged</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          ${filtered.map(e => `
            <tr data-row-id="${escapeHtml(String(e.id))}">
              <td class="mono">${formatDate(e.date)}</td>
              <td><span class="type-tag"><span class="ph ph-${typeIcon(e.type)}"></span>${typeLabel(e.type)}</span></td>
              <td class="mono strong"><button class="unit-history-link table-unit-link" type="button" data-unit="${escapeHtml(String(e.unit||''))}" data-equipment="${escapeHtml(e.type||'')}" onclick="showUnitHistory(this.dataset.unit,this.dataset.equipment)">#${escapeHtml(e.unit)}</button></td>
              <td class="num">${Number(e.value).toLocaleString('en-US')} <small>${unitSuffix(e.unitOfValue)}</small></td>
              <td class="dim">${escapeHtml(e.addedBy)}</td>
              <td class="dim">${formatAddedAt(e.createdAt)}</td>
              <td class="actions">${pendingReviewButton(e.id)}<button class="row-edit" title="Edit record" aria-label="Edit record" data-record-id="${escapeHtml(String(e.id))}" onclick="editEntry(this.dataset.recordId)"><span class="ph ph-pencil-simple"></span></button><button class="row-del" title="Delete" data-record-id="${escapeHtml(String(e.id))}" onclick="deleteEntry(this.dataset.recordId)"><span class="ph ph-trash"></span></button></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>`;
  reconcileRecordTable(container,markup);
}

function reconcileRecordTable(container,markup){
  const existing=container.querySelector("tbody");if(!existing){container.innerHTML=markup;return;}
  const template=document.createElement("template");template.innerHTML=markup;const next=template.content.querySelector("tbody");
  const old=new Map([...existing.rows].map(row=>[row.dataset.rowId,row]));
  const wanted=new Set([...next.rows].map(row=>row.dataset.rowId));
  for(const [id,row] of old){if(!wanted.has(id)){row.remove();old.delete(id);}}
  let cursor=existing.firstElementChild;
  for(const row of [...next.rows]){
    const previous=old.get(row.dataset.rowId);let chosen=row;
    if(previous){old.delete(row.dataset.rowId);if(previous.innerHTML===row.innerHTML)chosen=previous;else{if(cursor===previous)cursor=previous.nextElementSibling;previous.remove();}}
    if(chosen!==cursor)existing.insertBefore(chosen,cursor);
    cursor=chosen.nextElementSibling;
  }
  for(const row of old.values())row.remove();
}

function formatDate(iso){
  const d = new Date(iso+'T00:00:00');
  return d.toLocaleDateString('en-US', {weekday:'short', day:'2-digit', month:'2-digit'}).toUpperCase();
}

function formatAddedAt(ts){
  if(!ts) return '—';
  const d = new Date(ts);
  const datePart = d.toLocaleDateString('en-US', {day:'2-digit', month:'2-digit'});
  const timePart = d.toLocaleTimeString('en-US', {hour:'2-digit', minute:'2-digit'});
  return `${datePart} ${timePart}`;
}

const deletingRecords=new Set();
async function deleteEntry(id){
  id=String(id);if(deletingRecords.has(id))return;
  const record=entries.find(e=>String(e.id)===id);if(!record)return;
  const unit='#'+record.unit;deletingRecords.add(id);
  let writing=false,button=null;
  try{
    // A queued record may have finished uploading while the confirmation was open.
    if(readOfflineQueue().some(row=>String(row.id)===id)){
      if(!await oilConfirm('This unsynced draft will be discarded.',{title:'Discard draft?',confirm:'Discard',danger:true}))return;
      if(syncInFlight)await syncInFlight;
      if(readOfflineQueue().some(row=>String(row.id)===id)){
        beginWorkspaceWrite();writing=true;removeQueuedEntry(id);entries=entries.filter(row=>String(row.id)!==id);
        writeCachedEntries();refreshWorkspace();toast('Unit '+unit+' · Draft discarded','success');return;
      }
    }
    if(!await oilConfirm('This oil change record will be permanently deleted.',{title:'Delete record?',confirm:'Delete record',danger:true}))return;
    if(!navigator.onLine){toast('You are offline. Record was not deleted.','error');return;}
    beginWorkspaceWrite();writing=true;
    button=[...document.querySelectorAll('.row-del,.del')].find(b=>b.dataset.recordId===id);
    if(button){button.disabled=true;button.setAttribute('aria-busy','true');}
    await api('DELETE','/api/entries/'+encodeURIComponent(id));
    entries=entries.filter(e=>String(e.id)!==id);
    writeCachedEntries();refreshWorkspace();toast('Unit '+unit+' · Record deleted','success');
  }catch(e){toast('Could not delete unit '+unit+'. Try again.','error');}
  finally{deletingRecords.delete(id);if(button){button.disabled=false;button.removeAttribute('aria-busy');}if(writing)endWorkspaceWrite();}
}

function setSearchType(type){
  searchType=type;
  const equipmentSelect=document.getElementById('search-type-select');
  if(equipmentSelect){equipmentSelect.value=type;syncWorkspaceSelect(equipmentSelect);}
  document.querySelectorAll('[data-search-type]').forEach(el=>{const active=el.dataset.searchType===type;el.classList.toggle('active',active);if(el.tagName==='BUTTON')el.setAttribute('aria-pressed',String(active));});
  renderSearch();
}
function chicagoCalendarDate(){
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const o={}; parts.forEach(p=>o[p.type]=p.value);
  return new Date(Date.UTC(Number(o.year),Number(o.month)-1,Number(o.day)));
}
function utcISODate(d){ return `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`; }
function searchRange(kind){
  const base=chicagoCalendarDate(); const today=utcISODate(base);
  let from=today,to=today;
  if(kind==='yesterday'){ const d=new Date(base); d.setUTCDate(d.getUTCDate()-1); from=to=utcISODate(d); }
  if(kind==='week'){ const d=new Date(base); const day=(d.getUTCDay()+6)%7; d.setUTCDate(d.getUTCDate()-day); from=utcISODate(d); }
  if(kind==='month'){ const d=new Date(base); d.setUTCDate(1); from=utcISODate(d); }
  return {from,to};
}
function setSearchRange(kind){
  const {from,to}=searchRange(kind);
  document.getElementById('search-from').value=from; document.getElementById('search-to').value=to; renderSearch();
}
function clearSearch(){
  ['search-unit','search-from','search-to'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
  currentScope='all';
  setSearchType('all');
}
function getSearchResults(){
  const q=(document.getElementById('search-unit')?.value||'').trim().toLowerCase();
  const from=document.getElementById('search-from')?.value||''; const to=document.getElementById('search-to')?.value||'';
  return entries.filter(e=>{
    if(currentScope==='mine'&&user&&e.addedBy!==user.name)return false;
    if(q && !String(e.unit||'').toLowerCase().includes(q)) return false;
    if(from && e.date<from) return false; if(to && e.date>to) return false;
    if(searchType!=='all' && e.type!==searchType) return false;
    return true;
  }).sort((a,b)=>b.date.localeCompare(a.date)||(b.createdAt||0)-(a.createdAt||0));
}
function renderSearch(){renderList();}
async function exportSearchXLSX(){return exportXLSX();}
let activityLoaded=false, activityLoading=false, lastActivityRender=null;
async function loadActivity(background=false){
  const box=document.getElementById('activity-list'); if(!box || activityLoading)return;
  activityLoading=true;if(!background||!activityLoaded)box.setAttribute('aria-busy','true');
  if(activityLoaded)renderActivity();else box.innerHTML=loadingRows(6);
  const owner=user;
  try{ const rows=await api('GET','/api/activity');if(owner!==user)return;activityEntries=rows;activityLoaded=true;renderActivity(); }
  catch(e){if(!activityLoaded)box.innerHTML='<div class="table-empty"><span class="ph ph-warning"></span><p>Activity could not be loaded.</p><button class="btn activity-more" type="button" onclick="loadActivity()">Retry</button></div>';else if(!background)toast('Could not refresh activity','error');}
  finally{activityLoading=false;box.removeAttribute('aria-busy');}
}
function activityDateISO(ts){
  if(!ts) return '';
  const d=new Date(ts);
  return new Intl.DateTimeFormat('en-CA',{timeZone:'America/Chicago',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);
}
function activityDayLabel(iso){
  if(!iso)return '';
  const today=chicagoTodayISO();
  const d=new Date(iso+'T12:00:00');
  const y=new Date(today+'T12:00:00');
  const diff=Math.round((y-d)/86400000);
  if(diff===0)return 'Today';
  if(diff===1)return 'Yesterday';
  return new Intl.DateTimeFormat('en-US',{weekday:'short',month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(iso+'T00:00:00Z'));
}
function setActivityAction(action){
  const el=document.getElementById('activity-action');
  if(el)el.value=action;
  renderActivity();
}
function setActivityRange(kind){
  const {from,to}=searchRange(kind);
  document.getElementById('activity-from').value=from;
  document.getElementById('activity-to').value=to;
  renderActivity();
}
function clearActivityFilters(){
  ['activity-unit','activity-from','activity-to'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
  setActivityAction('all');
}
function activityActionLabel(action){return action==='maintenance_planned'?'Service planned':action==='maintenance_cancelled'?'Plan cancelled':action==='added'?'Added':action==='edited'?'Edited':action==='deleted'?'Deleted':action==='deleted_all'?'Bulk deletion':'Activity';}
function activityActionIcon(action){return String(action||'').startsWith('maintenance_')?'calendar-check':action==='added'?'plus':action==='edited'?'pencil-simple':action==='deleted'||action==='deleted_all'?'trash':'clock-counter-clockwise';}
function getActivityResults(){
  const q=(document.getElementById('activity-unit')?.value||'').trim().toLowerCase();
  const action=document.getElementById('activity-action')?.value||'all';
  const from=document.getElementById('activity-from')?.value||'';
  const to=document.getElementById('activity-to')?.value||'';
  return activityEntries.filter(a=>{
    const day=activityDateISO(a.timestamp);
    return (!q||[a.unit,a.description,a.user,activityActionLabel(a.action)].some(value=>String(value||'').toLowerCase().includes(q))) &&
      (action==='all'||a.action===action||(!isDesktop()&&action==='deleted'&&a.action==='deleted_all')) &&
      (!from||day>=from)&&(!to||day<=to);
  }).sort((a,b)=>(b.timestamp||0)-(a.timestamp||0));
}
function renderActivityTable(box,rows){
  box.innerHTML=`<div class="table-wrap"><table class="data activity-data" aria-label="Activity log"><thead><tr>
    <th>Date and time</th><th>Action</th><th>Unit</th><th>Details</th><th>User</th>
    </tr></thead><tbody>${rows.map(a=>{
      const unit=String(a.unit||'');
      const action=a.action==='deleted_all'?'deleted':a.action;
      const style=['added','edited','deleted'].includes(action)?action:'other';
      return `<tr><td class="dim activity-time-cell">${escapeHtml(formatActivityTime(a.timestamp))}</td>
        <td><span class="activity-table-action action-${style}"><span class="ph ph-${activityActionIcon(a.action)}" aria-hidden="true"></span>${escapeHtml(activityActionLabel(a.action))}</span></td>
        <td>${unit?`<button class="unit-history-link table-unit-link" type="button" data-unit="${escapeHtml(unit)}" onclick="showUnitHistory(this.dataset.unit)">#${escapeHtml(unit)}</button>`:'—'}</td>
        <td class="activity-details-cell">${escapeHtml(a.description||activityActionLabel(a.action))}</td>
        <td class="dim activity-user-cell">${escapeHtml(a.user||'Unknown')}</td></tr>`;
    }).join('')}</tbody></table></div>`;
}
function renderActivity(){
  updateWorkspaceDateLabels();
  const action=document.getElementById('activity-action')?.value||'all';
  syncWorkspaceSelect(document.getElementById('activity-action'));
  document.querySelectorAll('[data-activity-action]').forEach(btn=>{
    const active=btn.dataset.activityAction===action;
    btn.classList.toggle('active',active);btn.setAttribute('aria-pressed',String(active));
  });
  const box=document.getElementById('activity-list'); if(!box)return;
  const sig=JSON.stringify(['activity-unit','activity-action','activity-from','activity-to'].map(id=>document.getElementById(id)?.value||''));
  if(sig!==activityFilterSignature){activityLimit=100;activityFilterSignature=sig;}
  if(activityLoading&&!activityLoaded)return;
  const rows=getActivityResults();
  const renderSig=JSON.stringify([sig,activityLimit,isDesktop(),rows]);
  if(lastActivityRender===renderSig&&box.firstChild)return;lastActivityRender=renderSig;
  const counts={total:rows.length,added:0,edited:0,deleted:0};
  rows.forEach(a=>{if(a.action==='deleted_all')counts.deleted++;else if(['added','edited','deleted'].includes(a.action))counts[a.action]++;});
  ['total','added','edited','deleted'].forEach(k=>{const el=document.getElementById('activity-'+k);if(el)el.textContent=counts[k];});
  const visible=document.getElementById('activity-visible');
  if(visible)visible.textContent=rows.length+' '+(rows.length===1?'event':'events');
  if(!rows.length){box.innerHTML='<div class="table-empty activity-empty"><span class="ph ph-clock-counter-clockwise"></span><p>No activity found</p><small>Try changing your filters.</small></div>';return;}
  if(isDesktop()){renderActivityTable(box,rows.slice(0,activityLimit));if(rows.length>activityLimit)box.insertAdjacentHTML('beforeend','<button class="btn activity-more" type="button" onclick="activityLimit+=100;renderActivity()">Load older activity</button>');return;}
  const groups=[];
  rows.forEach(a=>{const day=activityDateISO(a.timestamp);let g=groups.find(x=>x.day===day);if(!g){g={day,rows:[]};groups.push(g);}g.rows.push(a);});
  box.innerHTML=groups.map(g=>`<section class="activity-group"><div class="activity-day"><span>${activityDayLabel(g.day)}</span><em>${g.rows.length} ${g.rows.length===1?'event':'events'}</em></div>${g.rows.map(a=>{
    const icon=activityActionIcon(a.action);
    const title=escapeHtml(a.description||activityActionLabel(a.action));
    const user=escapeHtml(a.user||'Unknown');
    return `<div class="activity-row"><div class="activity-icon action-${escapeHtml(a.action)}"><span class="ph ph-${icon}"></span></div><div class="activity-main"><strong>${title}</strong><div class="activity-meta"><span>${user}</span><span>${formatActivityTime(a.timestamp)}</span></div></div><span class="activity-action action-${escapeHtml(a.action)}">${escapeHtml(activityActionLabel(a.action))}</span></div>`;
  }).join('')}</section>`).join('');
}
function formatActivityTime(ts){ if(!ts)return '—'; return new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',month:'short',day:'2-digit',hour:'numeric',minute:'2-digit',hour12:true}).format(new Date(ts))+' CT'; }

function buildListText(list){
  const rows = [...list].sort((a,b)=> a.date.localeCompare(b.date));
  if(rows.length===0) return null;
  let txt = `OIL CHANGE LIST\n`;
  rows.forEach(e=>{ txt += `${formatShortDate(e.date)}  ${e.type.padEnd(2,' ')}  #${e.unit}  ->  ${Number(e.value).toLocaleString('en-US')} ${unitSuffix(e.unitOfValue)}\n`; });
  txt += `\nTotal: ${rows.length} units`;
  return txt;
}
function formatShortDate(iso){ const [y,m,d] = iso.split('-'); return `${m}/${d}`; }

function getVisibleList(){
  if(document.getElementById('search-unit'))return getSearchResults();
  let filtered = entries.filter(e => currentFilter==='all' || e.type===currentFilter);
  if(currentScope==='mine' && user) filtered = filtered.filter(e => e.addedBy===user.name);
  return filtered;
}

async function exportXLSX(list = getVisibleList()){
  if(list.length===0){ toast('No records'); return; }
  const rows = [...list].sort((a,b)=>a.date.localeCompare(b.date));

  const wb = new ExcelJS.Workbook();
  wb.creator = 'OILLOG'; wb.created = new Date();
  const ws = wb.addWorksheet('Oil Change List', { views:[{ state:'frozen', ySplit:1 }] });

  ws.columns = [
    { header:'Date', key:'date', width:13 },
    { header:'Unit Type', key:'type', width:12 },
    { header:'Unit Number', key:'unit', width:14 },
    { header:'Value', key:'value', width:14 },
    { header:'Unit', key:'unitOfValue', width:10 },
    { header:'Added By', key:'addedBy', width:18 },
  ];

  const RED = 'FFC8102E', DARK = 'FF1A1A1A', LIGHT = 'FFF9F7F5', BORDER = 'FFE5E3E0';

  const header = ws.getRow(1);
  header.height = 24;
  header.eachCell(cell=>{
    cell.font = { bold:true, color:{argb:'FFFFFFFF'}, size:11, name:'Calibri' };
    cell.fill = { type:'pattern', pattern:'solid', fgColor:{argb:RED} };
    cell.alignment = { vertical:'middle', horizontal:'left' };
    cell.border = { bottom:{style:'thin', color:{argb:RED}} };
  });

  rows.forEach((e, i)=>{
    const row = ws.addRow({
      date: e.date,
      type: typeLabel(e.type),
      unit: e.unit,
      value: Number(e.value),
      unitOfValue: e.unitOfValue==='hr' ? 'Hours' : 'Miles',
      addedBy: e.addedBy,
    });
    row.eachCell(cell=>{
      cell.font = { name:'Calibri', size:11, color:{argb:DARK} };
      cell.border = { bottom:{style:'thin', color:{argb:BORDER}} };
      cell.alignment = { vertical:'middle' };
      if(i % 2 === 1) cell.fill = { type:'pattern', pattern:'solid', fgColor:{argb:LIGHT} };
    });
    row.getCell('unit').font = { name:'Consolas', size:11, bold:true, color:{argb:DARK} };
    row.getCell('value').numFmt = '#,##0';
    row.getCell('value').alignment = { horizontal:'right' };
  });

  ws.autoFilter = { from:'A1', to: String.fromCharCode(65+ws.columns.length-1)+'1' };

  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], { type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = `oil-change-list_${new Date().toISOString().slice(0,10)}.xlsx`;
  a.click(); URL.revokeObjectURL(url);
  toast('Excel downloaded');
}
function shareList(){
  const txt = buildListText(getVisibleList());
  if(!txt){ toast('No records'); return; }
  if(navigator.share){
    navigator.share({ title:'Oil Change List', text:txt }).catch(()=>{});
  } else {
    navigator.clipboard.writeText(txt).then(()=> toast('Copied')).catch(()=> toast('Could not copy'));
  }
}

function unitDirectory(records,profiles,intervals){
  const map=new Map();
  const key=(type,unit)=>type+'_'+String(unit).trim().toLowerCase();
  for(const row of records){
    if(!['T','R'].includes(row.type)||!String(row.unit||'').trim())continue;
    const k=key(row.type,row.unit),item=map.get(k)||{type:row.type,unit:String(row.unit).trim(),last:null,profile:null};
    if(!item.last||String(row.date)>String(item.last.date)||(row.date===item.last.date&&Number(row.createdAt||0)>Number(item.last.createdAt||0)))item.last=row;
    map.set(k,item);
  }
  for(const [raw,profile] of Object.entries(profiles||{})){
    const type=raw.slice(0,1),unit=raw.slice(2);
    if(raw[1]!=='_'||!['T','R'].includes(type)||!unit)continue;
    const k=key(type,unit),item=map.get(k)||{type,unit,last:null,profile:null};
    if(!item.profile||Number(profile?.updatedAt||0)>Number(item.profile?.updatedAt||0))item.profile=profile;
    map.set(k,item);
  }
  const numeric=v=>v!==null&&v!==undefined&&String(v).trim()!==''&&Number.isFinite(Number(v))&&Number(v)>=0?Number(v):null;
  return [...map.values()].map(item=>{
    const measure=item.type==='R'?'hr':'mi',last=numeric(item.last?.value),current=numeric(item.profile?.currentValue),interval=numeric(intervals?.[item.type]);
    const compatible=item.last?.unitOfValue===measure;
    const next=compatible&&last!==null&&interval>0?last+interval:null;
    const status=next===null||current===null||current<last?'unknown':current>=next?'over':current>=last+interval*.85?'warn':'ok';
    return {...item,lastReading:last,current,next,status,measure};
  }).sort((a,b)=>a.unit.localeCompare(b.unit,undefined,{numeric:true})||a.type.localeCompare(b.type));
}
function setUnitStatus(status){unitStatusFilter=status;renderUnitsPage();}
function resetUnitFilters(){
  document.getElementById('units-query').value='';document.getElementById('units-type').value='all';syncWorkspaceSelect(document.getElementById('units-type'));setUnitStatus('all');
}
let lastUnitsRender=null;
function renderUnitsPage(){
  const box=document.getElementById('units-results');if(!box)return;
  const q=(document.getElementById('units-query')?.value||'').trim().toLowerCase(),type=document.getElementById('units-type')?.value||'all';
  document.querySelectorAll('[data-unit-status]').forEach(btn=>{const active=btn.dataset.unitStatus===unitStatusFilter;btn.classList.toggle('active',active);btn.setAttribute('aria-pressed',String(active));});
  const rows=unitDirectory(entries,unitProfiles,serviceIntervals).filter(u=>(type==='all'||u.type===type)&&u.unit.toLowerCase().includes(q)&&(unitStatusFilter==='all'||u.status===unitStatusFilter));
  setCount('units-total',rows.length);for(const status of ['over','warn','unknown'])setCount('units-'+status,rows.filter(u=>u.status===status).length);
  const sig=JSON.stringify([q,type,unitStatusFilter,rows]);
  if(lastUnitsRender===sig&&box.firstChild)return;lastUnitsRender=sig;
  if(!rows.length){box.innerHTML='<div class="table-empty"><span class="ph ph-truck"></span><p>No matching units.</p></div>';return;}
  const label={ok:'Within interval',warn:'Due soon',over:'Overdue',unknown:'Unknown'};
  const value=(n,measure)=>n===null?'—':n.toLocaleString('en-US')+' '+unitSuffix(measure);
  const state=u=>`<span class="unit-service-state status-${u.status}"><span></span>${label[u.status]}</span>`;
  const history=u=>`<button type="button" class="unit-history-link table-unit-link" data-unit="${escapeHtml(u.unit)}" data-equipment="${u.type}" onclick="showUnitHistory(this.dataset.unit,this.dataset.equipment)">#${escapeHtml(u.unit)}</button>`;
  if(isDesktop()){
    box.innerHTML=`<div class="table-wrap"><table class="data units-data"><thead><tr><th>Unit</th><th>Type</th><th>Last service</th><th>Last reading</th><th>Current reading</th><th>Next service at</th><th>Status</th></tr></thead><tbody>${rows.map(u=>`<tr><td>${history(u)}</td><td><span class="type-tag"><span class="ph ph-${typeIcon(u.type)}"></span>${typeLabel(u.type)}</span></td><td class="dim">${escapeHtml(u.last?.date||'—')}</td><td>${value(u.lastReading,u.last?.unitOfValue||u.measure)}</td><td>${value(u.current,u.measure)}</td><td>${value(u.next,u.measure)}</td><td>${state(u)}</td></tr>`).join('')}</tbody></table></div>`;
  }else{
    box.innerHTML=rows.map(u=>`<div class="card mobile-unit-row"><div class="unit-row-top">${history(u)}${state(u)}</div><div>${typeLabel(u.type)} · ${escapeHtml(u.last?.date||'No service recorded')}</div><div>Last ${value(u.lastReading,u.last?.unitOfValue||u.measure)} · Current ${value(u.current,u.measure)}</div><div>Next ${value(u.next,u.measure)}</div></div>`).join('');
  }
}

// Floating windows use the clicked row as their desktop anchor, and center on phones.
function positionWorkspacePopup(dialog,anchor){
 if(!dialog?.open)return;
 if(!isDesktop()||!anchor?.isConnected){dialog.style.left='';dialog.style.top='';dialog.classList.remove('anchored-popup');return;}
 dialog.classList.add('anchored-popup');
 const r=anchor.getBoundingClientRect(),gap=9,pad=12,w=dialog.offsetWidth,h=dialog.offsetHeight;
 const left=Math.max(pad,Math.min(dialog.classList.contains('history-popup')?r.left:r.right-w,window.innerWidth-w-pad));
 const below=r.bottom+gap,above=r.top-h-gap;
 const top=below+h<=window.innerHeight-pad?below:above>=pad?above:Math.max(pad,Math.min(below,window.innerHeight-h-pad));
 dialog.style.left=left+'px';dialog.style.top=top+'px';
}
let historyAnchor=null;
function showUnitHistory(unit,type){
  const dialog=document.getElementById('unit-history-overlay'),list=document.getElementById('unit-history-list');
  if(!dialog||!list)return;
  historyAnchor=document.activeElement;
  const clean=String(unit||'').trim(),pending=new Set(readOfflineQueue().map(e=>String(e.id)));
  const rows=entries.filter(e=>String(e.unit||'').trim().toLowerCase()===clean.toLowerCase()&&(!type||e.type===type))
    .sort((a,b)=>String(b.date).localeCompare(String(a.date))||(b.createdAt||0)-(a.createdAt||0));
  const real=rows.filter(e=>!pending.has(String(e.id))),types=[...new Set(real.map(e=>e.type))];
  const equipment=type||(types.length===1?types[0]:'');
  const profile=equipment?unitDirectory(real,unitProfiles,serviceIntervals).find(u=>u.type===equipment&&u.unit.toLowerCase()===clean.toLowerCase()):null;
  const title=document.getElementById('unit-history-title');
  title.textContent='Unit #'+clean;
  document.getElementById('unit-history-summary').textContent=(equipment?typeLabel(equipment)+' · ':'')+'Oil change history';
  const fmt=n=>n!=null&&Number.isFinite(Number(n))?Number(n).toLocaleString('en-US'):'—';
  const dates=real.map(e=>e.date).filter(Boolean),latest=dates[0]||'—';
  const status=profile?{ok:'Within interval',warn:'Due soon',over:'Overdue',unknown:'Reading needed'}[profile.status]:'—';
  const metrics=[['Oil changes',String(real.length)],['Last service',latest],['Next service',profile?.next!=null?fmt(profile.next)+' '+unitSuffix(profile.measure):'—']];
  document.getElementById('unit-history-metrics').innerHTML=metrics.map(([label,v])=>'<div><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(v)+'</strong></div>').join('');
  let details=profile?'<div class="history-popup-status"><span>Current reading: '+escapeHtml(profile.current==null?'Not available':fmt(profile.current)+' '+unitSuffix(profile.measure))+'</span><span class="unit-service-state status-'+profile.status+'"><span></span>'+status+'</span></div>':'';
  const previousByRow=new Map(),olderByType=new Map();
  for(let i=rows.length-1;i>=0;i--){const r=rows[i],k=r.type+'_'+r.unitOfValue;previousByRow.set(r,olderByType.get(k));if(!pending.has(String(r.id)))olderByType.set(k,r);}
  details+=rows.length?'<div class="history-table-title">Service records</div><div class="history-table"><div class="history-table-head"><span>Date / equipment</span><span>Reading</span><span>Recorded by</span></div>'+rows.map((e,i)=>{
    const prev=previousByRow.get(e);
    const gap=prev&&e.value!==''&&prev.value!==''&&Number.isFinite(Number(e.value))&&Number.isFinite(Number(prev.value))&&Number(e.value)>Number(prev.value)&&!pending.has(String(e.id))?Number(e.value)-Number(prev.value):null;
    return '<div class="history-record"><div><strong>'+escapeHtml(e.date||'—')+'</strong><small>'+escapeHtml(typeLabel(e.type))+(pending.has(String(e.id))?' · Pending sync':'')+'</small></div><div><strong>'+escapeHtml(fmt(e.value))+' <small>'+escapeHtml(unitSuffix(e.unitOfValue))+'</small></strong>'+(gap!=null?'<small>+'+escapeHtml(fmt(gap))+' since last</small>':'')+'</div><div><span>'+escapeHtml(e.addedBy||'Unknown')+'</span></div></div>';
  }).join('')+'</div>':'<div class="history-empty"><span class="ph ph-tray"></span><p>No history for this unit.</p></div>';
  list.innerHTML=details;
  if(!dialog.open)dialog.showModal();positionWorkspacePopup(dialog,historyAnchor);
  dialog.querySelector('.history-popup-close').focus({preventScroll:true});
}
function closeUnitHistory(){
 const dialog=document.getElementById('unit-history-overlay');if(dialog?.open)dialog.close();
}
const historyDialog=document.getElementById('unit-history-overlay');
if(historyDialog?.tagName==='DIALOG'){
 historyDialog.addEventListener('cancel',e=>{e.preventDefault();closeUnitHistory();});
 historyDialog.addEventListener('close',()=>{if(historyAnchor?.isConnected)historyAnchor.focus({preventScroll:true});historyAnchor=null;});
 historyDialog.addEventListener('click',e=>{if(e.target===historyDialog){const r=historyDialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeUnitHistory();}});
 window.addEventListener('resize',()=>positionWorkspacePopup(historyDialog,historyAnchor));
}

function updateProfileInitials(){
  const initials=(user?.name||user?.username||'').trim().split(/\s+/).filter(Boolean).slice(0,2).map(s=>s[0].toUpperCase()).join('')||'—';
  document.querySelectorAll('.user-initials').forEach(el=>el.textContent=initials);
}
function renderSettings(){
  const theme=document.getElementById('settings-theme');if(theme){theme.value=document.documentElement.dataset.theme||'light';syncWorkspaceSelect(theme);}
  document.getElementById('settings-total').textContent = user ? entries.filter(e=>e.addedBy===user.name).length : 0;
  // Live build stamp: if this still shows an older number after a deploy, the
  // page you are looking at came from a cache, not from the server.
  document.querySelectorAll('[data-build]').forEach(el => { el.textContent = APP_BUILD; });
}
async function saveName(){
  const name = document.getElementById('s-name').value.trim() || user.name;
  try{await api('POST','/auth/profile',{name});}
  catch(e){document.getElementById('s-name').value=user.name;toast('Could not update name. Try again.');return;}
  user.name = name; saveUserLocal(user);
  document.querySelectorAll('.userchip-name').forEach(n => { n.textContent = user.name; });
  updateProfileInitials();
  toast('Name updated');
}

// Desktop date fields share one calendar, while mobile keeps its own inputs.
let workspaceCalendarTrigger=null, workspaceCalendarView=null, editReturnFocus=null;
function updateWorkspaceDateLabels(){
  document.querySelectorAll('[data-calendar-target]').forEach(btn=>{
    const value=document.getElementById(btn.dataset.calendarTarget)?.value||'';
    const label=btn.querySelector('[data-calendar-label]');
    label.textContent=value?new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}).format(new Date(value+'T00:00:00Z')):btn.dataset.placeholder;
    label.classList.toggle('is-placeholder',!value);
    if(['search-from-trigger','search-to-trigger','activity-from-trigger','activity-to-trigger'].includes(btn.id))btn.setAttribute('aria-label',value?btn.dataset.placeholder+': '+label.textContent:btn.dataset.placeholder);
  });
  for(const group of ['search','activity']){
    const from=document.getElementById(group+'-from')?.value||'',to=document.getElementById(group+'-to')?.value||'';
    document.querySelectorAll('[data-'+group+'-range]').forEach(btn=>{
      const range=searchRange(btn.getAttribute('data-'+group+'-range'));
      const active=from===range.from&&to===range.to;
      btn.classList.toggle('active',active);btn.setAttribute('aria-pressed',String(active));
    });
  }
}
function workspaceDateAllowed(id,value){
  if(!value)return id!=='edit-date'&&id!=='f-date';
  if(id==='edit-date'||id==='f-date')return value<=chicagoTodayISO();
  const group=id.startsWith('activity-')?'activity':'search';
  const from=document.getElementById(group+'-from')?.value||'',to=document.getElementById(group+'-to')?.value||'';
  return !(id===group+'-from'&&to&&value>to)&&!(id===group+'-to'&&from&&value<from);
}
function openWorkspaceCalendar(btn){
  if(workspaceCalendarTrigger===btn){closeWorkspaceCalendar();return;}
  closeWorkspaceCalendar(false);
  workspaceCalendarTrigger=btn;
  const field=document.getElementById(btn.dataset.calendarTarget);
  const selected=field.value||chicagoTodayISO();
  workspaceCalendarView=new Date(selected.slice(0,7)+'-01T00:00:00Z');
  btn.setAttribute('aria-expanded','true');
  const popup=document.getElementById('desktop-date-popover');
  popup.classList.remove('hidden');
  renderWorkspaceCalendar();
  positionWorkspaceCalendar();
  (popup.querySelector('.selected:not(:disabled),.today:not(:disabled)')||popup.querySelector('button')).focus({preventScroll:true});
}
function closeWorkspaceCalendar(restore=true){
  if(!workspaceCalendarTrigger)return;
  const btn=workspaceCalendarTrigger;
  workspaceCalendarTrigger=null;
  btn.setAttribute('aria-expanded','false');
  document.getElementById('desktop-date-popover')?.classList.add('hidden');
  if(restore&&btn.isConnected)btn.focus({preventScroll:true});
}
function positionWorkspaceCalendar(){
  if(!workspaceCalendarTrigger)return;
  const popup=document.getElementById('desktop-date-popover');
  const rect=workspaceCalendarTrigger.getBoundingClientRect();
  const left=Math.max(8,Math.min(rect.left,window.innerWidth-popup.offsetWidth-8));
  const below=rect.bottom+7,above=rect.top-popup.offsetHeight-7;
  const top=below+popup.offsetHeight<=window.innerHeight-8?below:Math.max(8,above);
  popup.style.left=left+'px';popup.style.top=top+'px';
}
function workspaceCalendarMonth(delta){
  if(!workspaceCalendarView)return;
  workspaceCalendarView.setUTCMonth(workspaceCalendarView.getUTCMonth()+delta);
  renderWorkspaceCalendar();positionWorkspaceCalendar();
}
function workspaceMonthDays(view){
  const y=view.getUTCFullYear(),m=view.getUTCMonth();
  const first=new Date(Date.UTC(y,m,1));
  return {offset:(first.getUTCDay()+6)%7,days:new Date(Date.UTC(y,m+1,0)).getUTCDate()};
}
function renderWorkspaceCalendar(){
  if(!workspaceCalendarTrigger)return;
  const id=workspaceCalendarTrigger.dataset.calendarTarget,selected=document.getElementById(id).value;
  const today=chicagoTodayISO(),view=workspaceCalendarView;
  document.getElementById('workspace-calendar-month').textContent=new Intl.DateTimeFormat('en-US',{month:'long',year:'numeric',timeZone:'UTC'}).format(view);
  const {offset,days}=workspaceMonthDays(view);
  const grid=document.getElementById('workspace-calendar-days');
  grid.replaceChildren();
  for(let i=0;i<offset;i++)grid.append(document.createElement('span'));
  for(let day=1;day<=days;day++){
    const date=new Date(Date.UTC(view.getUTCFullYear(),view.getUTCMonth(),day)),iso=utcISODate(date);
    const button=document.createElement('button');
    button.type='button';button.textContent=day;
    button.setAttribute('aria-label',new Intl.DateTimeFormat('en-US',{dateStyle:'full',timeZone:'UTC'}).format(date));
    button.setAttribute('aria-pressed',String(iso===selected));
    button.disabled=!workspaceDateAllowed(id,iso);
    button.classList.toggle('today',iso===today);button.classList.toggle('selected',iso===selected);
    button.onclick=()=>chooseWorkspaceDate(iso);
    grid.append(button);
  }
  document.getElementById('workspace-calendar-clear').classList.toggle('hidden',id==='edit-date'||id==='f-date');
  document.getElementById('workspace-calendar-today').disabled=!workspaceDateAllowed(id,today);
}
function chooseWorkspaceDate(value){
  if(!workspaceCalendarTrigger)return;
  const id=workspaceCalendarTrigger.dataset.calendarTarget;
  if(!workspaceDateAllowed(id,value))return;
  document.getElementById(id).value=value;
  closeWorkspaceCalendar();
  updateWorkspaceDateLabels();
  if(id.startsWith('search-'))renderSearch();
  if(id.startsWith('activity-'))renderActivity();
}
document.addEventListener('click',e=>{
  if(workspaceCalendarTrigger&&!e.target.closest('#desktop-date-popover,[data-calendar-target]'))closeWorkspaceCalendar(false);
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&workspaceCalendarTrigger){e.preventDefault();closeWorkspaceCalendar();return;}
  if(e.key==='Escape'&&isDesktop()&&!document.getElementById('edit-record-overlay')?.classList.contains('hidden')){e.preventDefault();closeEditModal();}
});
window.addEventListener('resize',positionWorkspaceCalendar);
document.addEventListener('scroll',positionWorkspaceCalendar,true);

// Custom selects preserve the existing native values/change handlers.
let activeWorkspaceSelect=null;
function syncWorkspaceSelect(select){
  if(!select)return;
  const wrapper=select.closest('.custom-select');
  if(!wrapper)return;
  wrapper.querySelector('.custom-select-label').textContent=select.selectedOptions[0]?.textContent||'Select';
  wrapper.querySelectorAll('[role=option]').forEach((option,i)=>option.setAttribute('aria-selected',String(i===select.selectedIndex)));
}
function closeWorkspaceSelect(restore=true){
  if(!activeWorkspaceSelect)return;
  const wrapper=activeWorkspaceSelect;activeWorkspaceSelect=null;
  wrapper.querySelector('.custom-select-menu').classList.add('hidden');
  const trigger=wrapper.querySelector('.custom-select-trigger');trigger.setAttribute('aria-expanded','false');
  if(restore)trigger.focus();
}
function openWorkspaceSelect(wrapper,focus=true){
  if(activeWorkspaceSelect===wrapper){closeWorkspaceSelect();return;}
  closeWorkspaceSelect(false);closeWorkspaceCalendar(false);
  activeWorkspaceSelect=wrapper;const menu=wrapper.querySelector('.custom-select-menu'),trigger=wrapper.querySelector('.custom-select-trigger');
  menu.classList.remove('hidden');trigger.setAttribute('aria-expanded','true');
  menu.classList.toggle('above',trigger.getBoundingClientRect().bottom+menu.offsetHeight+8>window.innerHeight);
  if(focus)(menu.querySelector('[aria-selected=true]')||menu.querySelector('[role=option]'))?.focus({preventScroll:true});
}
function enhanceWorkspaceSelect(select){
  const wrapper=document.createElement('div');wrapper.className='custom-select';
  select.before(wrapper);wrapper.append(select);select.classList.add('hidden');
  const trigger=document.createElement('button');trigger.type='button';trigger.className='custom-select-trigger';trigger.id=select.id+'-trigger';
  trigger.setAttribute('aria-haspopup','listbox');trigger.setAttribute('aria-expanded','false');
  trigger.setAttribute('aria-controls',select.id+'-menu');
  const label=document.querySelector('label[for="'+select.id+'"]');if(label){label.htmlFor=trigger.id;trigger.setAttribute('aria-label',label.textContent.trim());}
  trigger.innerHTML='<span class="custom-select-label"></span><span class="ph ph-caret-down"></span>';
  const menu=document.createElement('div');menu.id=select.id+'-menu';menu.className='custom-select-menu hidden';menu.setAttribute('role','listbox');
  [...select.options].forEach((option,i)=>{
    const item=document.createElement('button');item.type='button';item.setAttribute('role','option');item.className='custom-select-option';
    const text=document.createElement('span');text.textContent=option.textContent;
    const check=document.createElement('span');check.className='ph ph-check';item.append(text,check);
    item.disabled=option.disabled;
    item.onclick=()=>{select.selectedIndex=i;syncWorkspaceSelect(select);closeWorkspaceSelect();select.dispatchEvent(new Event('change',{bubbles:true}));};
    menu.append(item);
  });
  wrapper.append(trigger,menu);trigger.onclick=()=>openWorkspaceSelect(wrapper);
  trigger.onkeydown=e=>{if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();openWorkspaceSelect(wrapper);}};
  menu.onkeydown=e=>{
    const items=[...menu.querySelectorAll('[role=option]:not(:disabled)')],i=items.indexOf(document.activeElement);
    if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){e.preventDefault();const next=e.key==='Home'?0:e.key==='End'?items.length-1:(i+(e.key==='ArrowDown'?1:-1)+items.length)%items.length;items[next]?.focus();}
    if(e.key==='Tab'){closeWorkspaceSelect(false);}
  };
  select.addEventListener('change',()=>syncWorkspaceSelect(select));syncWorkspaceSelect(select);
}
function positionEditWindow(){
  if(!isDesktop())return;
  const popup=document.querySelector('#edit-record-overlay .edit-record-modal');
  if(!popup||popup.closest('.hidden'))return;
  const rect=editReturnFocus?.getBoundingClientRect(),gap=9;
  let left=rect?rect.right-popup.offsetWidth:(window.innerWidth-popup.offsetWidth)/2;
  let top=rect?rect.bottom+gap:(window.innerHeight-popup.offsetHeight)/2;
  if(rect&&top+popup.offsetHeight>window.innerHeight-12)top=rect.top-popup.offsetHeight-gap;
  popup.style.left=Math.max(12,Math.min(left,window.innerWidth-popup.offsetWidth-12))+'px';
  popup.style.top=Math.max(12,Math.min(top,window.innerHeight-popup.offsetHeight-12))+'px';
}
document.addEventListener('click',e=>{
  if(activeWorkspaceSelect&&!e.target.closest('.custom-select'))closeWorkspaceSelect(false);
  if(!isDesktop()||editSaving)return;
  const popup=document.getElementById('edit-record-overlay');
  if(popup&&!popup.classList.contains('hidden')&&!e.target.closest('.edit-record-modal,#desktop-date-popover,.row-edit,.edit-mini'))closeEditModal();
});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&activeWorkspaceSelect){e.preventDefault();closeWorkspaceSelect();}});
window.addEventListener('resize',()=>{positionEditWindow();closeWorkspaceSelect(false);});

if(isDesktop())document.querySelectorAll('select.workspace-select').forEach(enhanceWorkspaceSelect);

let themeSwitching=false;
function applyWorkspaceTheme(value){
  document.documentElement.dataset.theme=value;
  document.documentElement.style.colorScheme=value;
  localStorage.setItem('oillog_workspace_theme',value);
  const meta=document.querySelector('meta[name="theme-color"]');if(meta)meta.content=value==='dark'?'#151617':'#ffffff';
  const select=document.getElementById('settings-theme');if(select){select.value=value;syncWorkspaceSelect(select);}
  const button=document.getElementById('header-theme');if(button){button.setAttribute('aria-label',value==='dark'?'Switch to light theme':'Switch to dark theme');button.querySelector('.ph').className='ph ph-'+(value==='dark'?'sun':'moon');}
}
function setWorkspaceTheme(theme,animate=true){
  const value=theme==='dark'?'dark':'light',root=document.documentElement;
  if(themeSwitching){const select=document.getElementById('settings-theme');if(select){select.value=root.dataset.theme;syncWorkspaceSelect(select);}return;}
  if(root.dataset.theme===value||!animate||window.matchMedia('(prefers-reduced-motion: reduce)').matches){applyWorkspaceTheme(value);return;}
  const btn=document.getElementById('header-theme'),rect=btn?.getBoundingClientRect();
  const x=rect?rect.left+rect.width/2:window.innerWidth/2,y=rect?rect.top+rect.height/2:window.innerHeight/2;
  const radius=Math.hypot(Math.max(x,innerWidth-x),Math.max(y,innerHeight-y));
  if(document.startViewTransition){
    root.style.setProperty('--theme-x',x+'px');root.style.setProperty('--theme-y',y+'px');root.style.setProperty('--theme-radius',radius+'px');
    root.classList.add('theme-reveal');themeSwitching=true;
    try{const transition=document.startViewTransition(()=>applyWorkspaceTheme(value));transition.finished.catch(()=>{}).finally(()=>{root.classList.remove('theme-reveal');themeSwitching=false;});return;}catch(e){root.classList.remove('theme-reveal');themeSwitching=false;}
  }
  root.classList.add('theme-fade');applyWorkspaceTheme(value);setTimeout(()=>root.classList.remove('theme-fade'),250);
}
setWorkspaceTheme(localStorage.getItem('oillog_workspace_theme')||'light',false);

// A lost active cookie can be recovered only by the server-validated remembered
// browser vault. Account changes in other tabs must never reuse this tab's drafts.
let recoveringSession=false;
async function handleSessionLoss(){
  if(recoveringSession||!user||!navigator.onLine)return;
  recoveringSession=true;const previous=user;
  try{
    const status=await api('POST','/auth/accounts/resume');
    if(previous!==user)return;
    if(status.ok&&status.user){
      if(String(status.user.username)!==String(previous.username)){location.reload();return;}
      updateSyncIndicator();return;
    }
    forceRelogin(status.mfa_required?'Complete your security verification.':'Your session ended. Choose a remembered account or sign in.');
    if(status.mfa_required){document.getElementById('l-username').value=status.username||'';mainMfaScreen(true);}
  }catch(e){updateSyncIndicator(true);}
  finally{recoveringSession=false;}
}
window.addEventListener('storage',event=>{
  if(event.key!==USER_KEY||!window.oillogAuthReady)return;
  const decode=value=>{try{return JSON.parse(value)?.username||null;}catch(e){return null;}};
  if(decode(event.oldValue)!==decode(event.newValue))location.reload();
});

// ── Init ───────────────────────────────────────────────────────────────────
(async function init(){
  if(!enforceDeviceShell()) return;
  user = loadUser();
  if(user && user.role!=='agent'){user=null;localStorage.removeItem(USER_KEY);}
  const sessionStatus=document.getElementById('login-session-status');
  mainLoginForm.classList.add('hidden');
  if(sessionStatus){sessionStatus.textContent='Checking your session…';sessionStatus.classList.remove('hidden');}
  try {
    const status = await api('POST', '/auth/accounts/resume');
    if(status.ok && status.user) {
      const su=status.user;
      user={method:su.method||'password',id:su.id,name:su.first_name||su.username,username:su.username||'',role:su.role||'agent'};
      saveUserLocal(user);
      if(status.remembered){try{localStorage.setItem('oillog_remember_preference','yes');}catch(e){}}
      await enterApp();
    }else{
      user=null;localStorage.removeItem(USER_KEY);
      if(status.mfa_required){document.getElementById('l-username').value=status.username||'';if(rememberPreference)rememberPreference.checked=!!status.remembered;mainMfaScreen(true);}
      else if(status.error==='challenge_expired')showLoginError('challenge_expired');
      mainLoginForm.classList.remove('hidden');icons();
    }
  } catch(e) {
    // Cached data is available offline, not a substitute for a failed online auth check.
    if(user&&!navigator.onLine)await enterApp();
    else{user=null;mainLoginForm.classList.remove('hidden');showLoginError('network_error');icons();}
  }finally{
    if(sessionStatus)sessionStatus.classList.add('hidden');
    window.oillogAuthReady=true;
    document.dispatchEvent(new CustomEvent('oillog-auth-ready'));
  }
  // ── Stale-build recovery ───────────────────────────────────────────────
  // A service worker can pin an old cached shell for good. Compare the build
  // the server is running against the build this page was loaded with, and if
  // the server is newer: drop every cache, unregister the worker, reload once.
  // Without this, a single stuck cache can hide a deploy indefinitely.
  const BUILD_KEY = 'oillog_build_seen';
  async function checkBuild(){
    let serverBuild = null;
    try {
      const r = await fetch(API_BASE + '/api/version?t=' + Date.now(), { cache: 'no-store' });
      if(r.ok) serverBuild = (await r.json()).build;
    } catch(e) { return; }               // offline — keep working from cache
    if(!serverBuild || String(serverBuild) === APP_BUILD) return;

    // Guard against a reload loop if the server keeps reporting a new build.
    const seen = sessionStorage.getItem(BUILD_KEY);
    if(seen === String(serverBuild)) return;
    sessionStorage.setItem(BUILD_KEY, String(serverBuild));

    try {
      if('caches' in window){
        const keys = await caches.keys();
        await Promise.all(keys.map(k => caches.delete(k)));
      }
      if('serviceWorker' in navigator){
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(reg => reg.unregister()));
      }
    } catch(e) {}
    location.reload();
  }
  checkBuild();

  if('serviceWorker' in navigator){
    window.addEventListener('load', ()=>{
      navigator.serviceWorker.register('service-worker.js').then(reg=>{
        // A worker was already waiting when we registered (e.g. update
        // arrived while the tab was in the background).
        if(reg.waiting) showUpdateBanner(reg.waiting);
        reg.addEventListener('updatefound', ()=>{
          const nw = reg.installing;
          if(!nw) return;
          nw.addEventListener('statechange', ()=>{
            // 'installed' + an existing controller means this is an update,
            // not the very first install — only then do we bug the user.
            if(nw.state === 'installed' && navigator.serviceWorker.controller){
              showUpdateBanner(nw);
            }
          });
        });
      }).catch(()=>{});

      let hasReloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', ()=>{
        if(hasReloaded) return;
        hasReloaded = true;
        window.location.reload();
      });
    });
  }
  let pendingWorker = null;
  function showUpdateBanner(worker){
    pendingWorker = worker;
    document.getElementById('update-banner').classList.add('show');
  }
  window.applyUpdate = function(){
    if(pendingWorker) pendingWorker.postMessage({type:'SKIP_WAITING'});
    document.getElementById('update-banner').classList.remove('show');
  };

  // ── Custom date picker ────────────────────────────────────────────────
  let dpCurrentMonth = new Date();
  window.openDatePicker = function(){
    const existing = document.getElementById('f-date').value;
    dpCurrentMonth = existing ? new Date(existing+'T00:00:00') : new Date();
    dpRender();
    document.getElementById('date-picker-overlay').classList.remove('hidden');
  };
  window.closeDatePicker = function(e){
    document.getElementById('date-picker-overlay').classList.add('hidden');
  };
  window.dpChangeMonth = function(delta){
    dpCurrentMonth = new Date(dpCurrentMonth.getFullYear(), dpCurrentMonth.getMonth()+delta, 1);
    dpRender();
  };
  function dpRender(){
    const y = dpCurrentMonth.getFullYear(), m = dpCurrentMonth.getMonth();
    document.getElementById('dp-month-label').textContent = dpCurrentMonth.toLocaleDateString('en-US',{month:'long', year:'numeric'});
    const selected = document.getElementById('f-date').value;
    const todayIso = new Date().toISOString().slice(0,10);
    const firstDay = new Date(y, m, 1);
    const startOffset = (firstDay.getDay()+6)%7; // Monday-first grid
    const daysInMonth = new Date(y, m+1, 0).getDate();
    let html = '';
    for(let i=0;i<startOffset;i++) html += `<div class="dp-cell empty">0</div>`;
    for(let d=1; d<=daysInMonth; d++){
      const iso = `${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
      const cls = ['dp-cell'];
      if(iso===todayIso) cls.push('today');
      if(iso===selected) cls.push('selected');
      html += `<button type="button" class="${cls.join(' ')}" onclick="dpSelectDate('${iso}')">${d}</button>`;
    }
    document.getElementById('dp-grid').innerHTML = html;
  }
  window.dpSelectDate = function(iso){
    document.getElementById('f-date').value = iso;
    const d = new Date(iso+'T00:00:00');
    const disp = document.getElementById('f-date-display');
    disp.textContent = d.toLocaleDateString('en-US',{weekday:'short', day:'2-digit', month:'short', year:'numeric'});
    disp.classList.remove('placeholder');
    closeDatePicker();
  };
  window.dpSelectToday = function(){
    dpSelectDate(chicagoTodayISO());
  };

  const addScreen = document.getElementById('screen-add');
  if(addScreen){
    function lockAppHeight(){
      // Pin the app to the viewport height only on phones — desktop scrolls normally
      if(window.innerWidth >= 860){ document.getElementById('app').style.height = ''; return; }
      const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
      document.getElementById('app').style.height = h + 'px';
    }
    lockAppHeight();
    window.addEventListener('resize', lockAppHeight);
    window.addEventListener('orientationchange', () => setTimeout(lockAppHeight, 100));
  }

  document.addEventListener('touchmove', (e) => {
    if(isAddScreenActive && window.innerWidth < 860) e.preventDefault();
  }, { passive: false });
  document.addEventListener('wheel', (e) => {
    if(isAddScreenActive && window.innerWidth < 860) e.preventDefault();
  }, { passive: false });
})();



