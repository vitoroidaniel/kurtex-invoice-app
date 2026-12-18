const $ = id => document.getElementById(id);
const messages = {invalid_credentials:'Incorrect username or password.', forbidden_role:'Administrator access required.', invalid_code:'Invalid or already used code.', rate_limited:'Too many attempts. Try again in a few minutes.', challenge_expired:'Verification expired. Sign in again.', recovery_unavailable:'Recovery key is invalid, expired or already used.', password_too_short:'Use a password of at least 12 characters.', invalid_account:'Select an existing administrator account.'};
function showError(error){$('login-error').textContent=messages[error]||'Unable to complete the request. Try again.';$('login-error').classList.remove('hidden')}
function screen(form, subtitle){['password-form','mfa-form','recovery-form'].forEach(id=>$(id).classList.toggle('hidden',id!==form));$('subtitle').textContent=subtitle;$('login-error').classList.add('hidden')}
async function api(path, data){const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),credentials:'same-origin',cache:'no-store'});const j=await r.json();if(!r.ok)throw Error(j.error);return j}
function bind(id,handler){$(id).addEventListener('submit',async e=>{e.preventDefault();$('login-error').classList.add('hidden');const button=$(id).querySelector('button[type=submit],button:not([type])');if(button)button.disabled=true;try{await handler()}catch(e){showError(e.message)}finally{if(button)button.disabled=false}})}
bind('password-form',async()=>{const r=await api('/auth/password-admin',{username:$('p-username').value,password:$('p-password').value,remember:$('remember').checked});$('p-password').value='';if(r.mfa_required){screen('mfa-form','Verify your identity.');$('mfa-code').focus()}else location.assign('/admin?fresh='+Date.now())});
bind('mfa-form',async()=>{const r=await api('/auth/mfa',{code:$('mfa-code').value});location.assign(['developer','super_admin'].includes(r.user.role)?'/admin?fresh='+Date.now():'/')});
$('recover-link').onclick=()=>screen('recovery-form','Recover access using your Railway-issued key.');
$('recovery-back').onclick=$('mfa-back').onclick=()=>location.assign('/admin-login');
$('find-accounts').onclick=async()=>{try{const r=await api('/auth/recovery',{action:'list',key:$('recovery-key').value});$('recovery-account').replaceChildren(...r.admins.map(name=>new Option(name,name)));$('recovery-account').classList.toggle('hidden',!r.admins.length);$('bootstrap-name').classList.toggle('hidden',!!r.admins.length);$('bootstrap-label').classList.toggle('hidden',!!r.admins.length);$('reset-fields').classList.remove('hidden')}catch(e){showError(e.message)}};
bind('recovery-form',async()=>{await api('/auth/recovery',{action:'reset',key:$('recovery-key').value,username:$('recovery-account').value||$('bootstrap-name').value,password:$('new-password').value});$('recovery-form').reset();screen('password-form','Password reset. Sign in with your new credentials.')});
if(new URLSearchParams(location.search).get('mfa')==='1')screen('mfa-form','Verify your identity.');


// Trigger the worker upgrade even when the user opens only the admin site.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/service-worker.js').then(reg => reg.update()).catch(()=>{});
}
