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
async function refresh(){
  const thisEpoch=epoch;const data=await api('GET','/auth/security');if(thisEpoch!==epoch)return;
  el('agent-security-status').textContent=data.enabled?'2FA enabled · '+data.recovery_remaining+' recovery codes remaining':'2FA not enabled';
  el('agent-mfa-start').classList.toggle('hidden',data.enabled);
  el('agent-password-code').classList.toggle('hidden',!data.enabled);
  const list=el('agent-sessions');list.replaceChildren();
  for(const row of data.sessions){
    const line=document.createElement('div');line.className='agent-session';
    const label=document.createElement('span');label.textContent=(row.current?'This device · ':'')+(row.device||'Browser')+' · expires '+new Date(row.expires*1000).toLocaleDateString();
    const button=document.createElement('button');button.type='button';button.className='btn security-action';button.textContent='Revoke';
    button.onclick=async()=>{if(!confirm(row.current?'Sign out this device?':'Revoke this session?'))return;button.disabled=true;try{await api('POST','/auth/security/revoke',{id:row.id});if(row.current)forceRelogin('Session revoked');else await refresh();}catch(e){msg(e.message);button.disabled=false;}};
    line.append(label,button);list.append(line);
  }
}
function bind(id,fn){el(id).addEventListener('submit',async event=>{event.preventDefault();const form=event.currentTarget,button=form.querySelector('button');button.disabled=true;msg('');const started=epoch;try{await fn(Object.fromEntries(new FormData(form)),started);}catch(e){if(started===epoch)msg(String(e.message).replaceAll('_',' '));}finally{form.reset();button.disabled=false;}});}
bind('agent-password-form',async(data,started)=>{await api('POST','/auth/security/password',data);if(started!==epoch)return;msg('Password changed. Other sessions revoked.');await refresh();});
bind('agent-mfa-start',async(data,started)=>{const r=await api('POST','/auth/security/enroll',data);if(started!==epoch)return;el('agent-mfa-qr').src=r.qr;el('agent-mfa-seed').textContent=r.seed;el('agent-mfa-confirm').classList.remove('hidden');});
bind('agent-mfa-confirm',async(data,started)=>{const r=await api('POST','/auth/security/confirm',data);if(started!==epoch)return;hideSecrets();el('agent-recovery-codes').textContent=r.recovery_codes.join('\n');el('agent-recovery').classList.remove('hidden');await refresh();msg('2FA enabled. Store recovery codes securely.');});
document.addEventListener('oillog-screen',event=>{hideSecrets();msg('');if(event.detail==='settings')refresh().catch(e=>msg(e.message));});
})();
