(()=>{
const el=id=>document.getElementById(id);
if(!el('backup-status'))return;
const feedback=text=>el('backup-feedback').textContent=text;
async function request(method,path,body){
  const res=await fetch('/admin/api'+path,{method,credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  const data=await res.json();if(!res.ok)throw Error(data.error||'Request failed');return data;
}
async function refresh(){
  const data=await request('GET','/backups');
  el('backup-status').textContent=(data.storage==='sqlite'?'SQLite':'JSON')+' · '+(data.automatic?'Automatic snapshots enabled':'Automatic snapshots disabled')+' · '+(data.encrypted_offload?'Encrypted bucket configured':'Bucket offload disabled')+' · '+data.count+' local snapshots';
  el('backup-upload').disabled=!data.encrypted_offload||!data.count;
  const tbody=el('backup-rows');tbody.replaceChildren();
  for(const backup of data.backups){
    const row=document.createElement('tr'),name=document.createElement('td'),size=document.createElement('td'),actions=document.createElement('td');
    name.textContent=backup.name;name.style.overflowWrap='anywhere';size.textContent=(backup.size/1024).toFixed(1)+' KB';
    const verify=document.createElement('button');verify.className='btn';verify.type='button';verify.textContent='Verify';
    verify.onclick=()=>run(verify,async()=>{const result=await request('GET','/backup/verify/'+encodeURIComponent(backup.name));feedback('Verified '+result.files+' files in '+backup.name);});
    const restore=document.createElement('button');restore.className='btn';restore.type='button';restore.textContent='Restore';restore.style.marginLeft='6px';
    restore.onclick=async()=>{const confirmation=await oilDialog({title:'Restore backup?',message:'This replaces current business data. A pre-restore backup will be created. Type '+backup.name+' to confirm.',inputLabel:'Snapshot filename',expected:backup.name,confirm:'Restore',danger:true});if(confirmation!==backup.name)return;await run(restore,async()=>{await request('GET','/backup/verify/'+encodeURIComponent(backup.name));await request('POST','/backup/restore/'+encodeURIComponent(backup.name),{confirm:confirmation});feedback('Business data restored. Authentication unchanged. Reload the admin panel.');await refresh();});};
    actions.append(verify,restore);row.append(name,size,actions);tbody.append(row);
  }
}
async function run(button,fn){button.disabled=true;feedback('');try{await fn();}catch(e){feedback(String(e.message).replaceAll('_',' '));}finally{button.disabled=false;}}
el('backup-create').onclick=()=>run(el('backup-create'),async()=>{const r=await request('POST','/backup',{label:'manual'});feedback(r.backup.offload_error?'Local backup created; bucket upload failed.':'Backup created and verified locally'+(r.backup.offloaded_to?' and uploaded to encrypted bucket.':'.'));await refresh();});
el('backup-upload').onclick=()=>run(el('backup-upload'),async()=>{await request('POST','/backup/offload',{});feedback('Encrypted bucket upload verified.');await refresh();});
el('backup-refresh').onclick=()=>run(el('backup-refresh'),refresh);
document.querySelector('[data-spanel=backups]')?.addEventListener('click',()=>refresh().catch(e=>feedback(e.message)));
})();
