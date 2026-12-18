(()=>{
const el=id=>document.getElementById(id);
if(!el('agent-security'))return;
const msg=text=>el('agent-security-feedback').textContent=text;
let epoch=0;
function hideSecrets(){
  epoch++;
  for(const id of ['agent-password-form','agent-mfa-start','agent-mfa-confirm'])el(id).reset();
  el('agent-mfa-confirm').classList.add('hidden');
  el('agent-mfa-qr').removeAttribute('src');el('agent-mfa-seed').textContent='';
  el('agent-recovery').classList.add('hidden');el('agent-recovery-codes').textContent='';
}
function deviceLabel(ua){
  ua=String(ua||'');
  const mobile=/iPhone|iPad|Android|Mobile/i.test(ua);
  const os=/iPhone/.test(ua)?'iPhone':/iPad/.test(ua)?'iPad':/Android/i.test(ua)?'Android':/Windows/.test(ua)?'Windows':/Macintosh|Mac OS/.test(ua)?'Mac':/Linux/.test(ua)?'Linux':'Unknown device';
  const browser=/Edg|EdgiOS|EdgA/.test(ua)?'Edge':/OPR|Opera/.test(ua)?'Opera':/Firefox|FxiOS/.test(ua)?'Firefox':/Chrome|CriOS/.test(ua)?'Chrome':/Safari/.test(ua)?'Safari':'Browser';
  return {title:browser+' on '+os,icon:mobile?'device-mobile':'desktop'};
}
function securityState(text,state,icon){
  const box=el('agent-security-status');box.dataset.state=state;box.replaceChildren();
  const mark=document.createElement('span');mark.className='ph ph-'+icon;mark.setAttribute('aria-hidden','true');
  const label=document.createElement('span');label.textContent=text;box.append(mark,label);
}
async function refresh(){
  const thisEpoch=epoch, list=el('agent-sessions');
  list.setAttribute('aria-busy','true');el('agent-session-count').textContent='';
  list.innerHTML=loadingRows(2);securityState('Checking security…','loading','shield');
  try{
    const data=await api('GET','/auth/security');if(thisEpoch!==epoch)return;
    securityState(data.enabled?'Two-factor authentication enabled':'Two-factor authentication not enabled',data.enabled?'enabled':'disabled',data.enabled?'shield-check':'shield-warning');
    el('agent-mfa-description').textContent=data.enabled?data.recovery_remaining+' recovery codes remaining':'Protect your account with an authenticator app';
    el('agent-mfa-start').classList.toggle('hidden',data.enabled);
    el('agent-password-code').classList.toggle('hidden',!data.enabled);
    list.replaceChildren();
    const sessions=[...data.sessions].sort((a,b)=>Number(b.current)-Number(a.current)||b.created-a.created);
    el('agent-session-count').textContent=sessions.length+' '+(sessions.length===1?'device':'devices');
    for(const row of sessions){
      const device=deviceLabel(row.device);
      const line=document.createElement('div');line.className='agent-session';
      const icon=document.createElement('span');icon.className='ph ph-'+device.icon+' session-icon';icon.setAttribute('aria-hidden','true');
      const info=document.createElement('div');info.className='session-info';
      const title=document.createElement('div');title.className='session-title';title.textContent=device.title;
      if(row.current){const badge=document.createElement('span');badge.className='session-current';badge.textContent='This device';title.append(badge);}
      const meta=document.createElement('div');meta.className='session-meta';meta.textContent='Expires '+new Date(row.expires*1000).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'});
      info.append(title,meta);
      const button=document.createElement('button');button.type='button';button.className='btn security-action';button.textContent=row.current?'Sign out':'Revoke';
      button.onclick=async()=>{if(!await oilConfirm(row.current?'This device will need to sign in again.':'This session will be signed out immediately.',{title:row.current?'Sign out this device?':'Revoke session?',confirm:row.current?'Sign out':'Revoke',danger:true}))return;button.disabled=true;try{await api('POST','/auth/security/revoke',{id:row.id});if(row.current)forceRelogin('Session revoked');else await refresh();}catch(e){msg(e.message);button.disabled=false;}};
      line.append(icon,info,button);list.append(line);
    }
    if(!sessions.length)list.textContent='No active sessions.';
    animateResults(list);
  }catch(e){
    if(thisEpoch!==epoch)return;
    securityState('Could not check account security','error','warning');
    list.replaceChildren();const retry=document.createElement('button');retry.type='button';retry.className='btn security-action';retry.textContent='Retry';retry.onclick=refresh;list.append(retry);msg('Could not load sessions. Please retry.');
  }finally{if(thisEpoch===epoch)list.removeAttribute('aria-busy');}
}
function bind(id,fn){el(id).addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,button=form.querySelector('button');button.disabled=true;msg('');const started=epoch;try{await fn(Object.fromEntries(new FormData(form)),started);}catch(e){if(started===epoch)msg(String(e.message).replaceAll('_',' '));}finally{form.reset();button.disabled=false;}});}
bind('agent-password-form',async(data,started)=>{await api('POST','/auth/security/password',data);if(started!==epoch)return;msg('Password changed. Other sessions revoked.');await refresh();});
bind('agent-mfa-start',async(data,started)=>{const r=await api('POST','/auth/security/enroll',data);if(started!==epoch)return;el('agent-mfa-qr').src=r.qr;el('agent-mfa-seed').textContent=r.seed;el('agent-mfa-confirm').classList.remove('hidden');});
bind('agent-mfa-confirm',async(data,started)=>{const r=await api('POST','/auth/security/confirm',data);if(started!==epoch)return;hideSecrets();el('agent-recovery-codes').textContent=r.recovery_codes.join('\n');el('agent-recovery').classList.remove('hidden');await refresh();msg('2FA enabled. Store recovery codes securely.');});
document.addEventListener('oillog-screen',event=>{hideSecrets();msg('');if(event.detail==='settings')refresh().catch(e=>msg(e.message));});
})();
