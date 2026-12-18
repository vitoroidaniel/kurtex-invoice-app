(() => {
  const el=id=>document.getElementById(id);
  if(!el('workspace-header'))return;
  const panels={export:['header-export','export-panel'],notifications:['header-notifications','notification-panel']};
  let renderSignature=null, opened=null, events=[],serverAlerts=[],readIds=new Set(),dismissedIds=new Set(),filter='all',feedError=false,feedLoading=false,feedLoaded=false,generation=0,exportBusy=false,timer=null;
  const key=()=> 'oillog_attention_read_v2_'+(user?.id||user?.username||'guest');
  const dismissKey=()=> 'oillog_attention_dismissed_v1_'+(user?.id||user?.username||'guest');
  const visibleEvents=()=>events.filter(row=>!dismissedIds.has(row.id));
  const unreadCount=()=>visibleEvents().filter(row=>!readIds.has(row.id)).length;
  function persistDismissed(){try{localStorage.setItem(dismissKey(),JSON.stringify([...dismissedIds].slice(-200)));}catch(e){}}
  function restoreDismissed(){try{const v=JSON.parse(localStorage.getItem(dismissKey())||'[]');return new Set(Array.isArray(v)?v:[]);}catch(e){return new Set();}}
  function dismissNotifications(ids){ids.forEach(id=>dismissedIds.add(id));persistDismissed();renderFeed();}
  function saveRead(){try{localStorage.setItem(key(),JSON.stringify([...readIds].slice(-100)));}catch(e){}}
  function restoreRead(){try{const v=JSON.parse(localStorage.getItem(key())||'[]');return new Set(Array.isArray(v)?v:[]);}catch(e){return new Set();}}
  function textNode(tag,className,text){const node=document.createElement(tag);node.className=className;node.textContent=text;return node;}
  function icon(name){const node=textNode('span','ph ph-'+name,'');node.setAttribute('aria-hidden','true');return node;}
  function buildAlerts(){
    if(!user){events=[];return;}
    const queue=readOfflineQueue(),review=queue.filter(e=>e.syncError),pending=queue.filter(e=>!e.syncError);
    const alerts=[];
    if(review.length)alerts.push({id:'review:'+review.map(e=>e.id).sort().join(','),title:'Records need your attention',detail:review.length+' oil change(s) could not sync.',icon:'warning-circle',target:'list'});
    if(pending.length)alerts.push({id:'pending:'+pending.map(e=>e.id).sort().join(','),title:'Waiting to sync',detail:pending.length+' oil change(s) saved on this device.',icon:'cloud-arrow-up',target:'list'});
    const units=unitDirectory(entries,unitProfiles,serviceIntervals);
    for(const status of ['over','warn']){
      const group=units.filter(u=>u.status===status);
      if(group.length)alerts.push({id:'service:'+status+':'+group.map(u=>u.type+u.unit+':'+u.next).join(','),title:status==='over'?'Service overdue':'Service due soon',detail:group.length+' unit(s) require maintenance attention.',icon:status==='over'?'warning':'clock',target:'units',filter:status});
    }
    const planned=units.filter(u=>{const p=u.profile?.maintenancePlan;return p?.date&&p.date<=chicagoTodayISO()&&!(u.last?.date>=p.date&&Number(u.last?.createdAt||0)>Number(p.createdAt||0));});
    if(planned.length)alerts.push({id:'appointments:'+planned.map(u=>u.type+u.unit+':'+u.profile.maintenancePlan.date).join(','),title:'Service appointments due',detail:planned.length+' scheduled service appointment(s) are due or late.',icon:'calendar-check',target:'maintenance'});
    const all=[...alerts,...serverAlerts];
    events=all;saveRead();
  }
  function renderFeed(){
    const badge=el('notification-badge'),count=unreadCount(),list=el('notification-list');
    badge.textContent=count>99?'99+':String(count);badge.classList.toggle('hidden',!count);
    el('header-notifications').setAttribute('aria-label',count?'Notifications, '+count+' unread':'Notifications');
    const visible=visibleEvents(),displayed=filter==='unread'?visible.filter(row=>!readIds.has(row.id)):visible;
    el('notification-read').disabled=count===0;
    el('notification-clear').disabled=visible.length===0;
    el('notification-all').setAttribute('aria-pressed',String(filter==='all'));
    el('notification-unread').setAttribute('aria-pressed',String(filter==='unread'));
    el('notification-unread-count').textContent=count?String(count):'';
    if(opened!=='notifications')return;
    const signature=JSON.stringify([displayed,[...readIds],[...dismissedIds],filter,feedError,feedLoaded,feedLoading&&!feedLoaded]);
    if(signature===renderSignature&&list.firstChild)return;renderSignature=signature;list.replaceChildren();
    if(!feedLoaded&&feedLoading&&!events.length){list.innerHTML=loadingRows(3);return;}
    if(feedError){const note=textNode('div','notification-message','Some notifications could not be refreshed.');const retry=textNode('button','header-text-action','Retry');retry.type='button';retry.onclick=refresh;note.append(retry);list.append(note);}
    if(!displayed.length&&!feedError){const empty=textNode('div','notification-message','');empty.append(icon('bell-slash'),textNode('strong','',filter==='unread'?'No unread notifications':'You’re all caught up'),textNode('span','',filter==='unread'?'All notifications have been read.':'New alerts will appear here.'));list.append(empty);}
    for(const event of displayed){
      const item=textNode('div','notification-item'+(!readIds.has(event.id)?' unread':''),'');
      const row=textNode('button','notification-row attention-row','');row.type='button';
      const symbol=icon(event.icon);symbol.classList.add('notification-icon');const content=textNode('div','notification-body','');
      content.append(textNode('strong','notification-title',event.title),textNode('small','notification-meta',event.detail));
      row.append(symbol,content);if(!readIds.has(event.id))row.append(textNode('span','notification-unread-dot',''));
      row.onclick=()=>{readIds.add(event.id);saveRead();closePanel();showScreen(event.target);if(event.filter){setUnitStatus(event.filter);const select=el('units-status-mobile');if(select)select.value=event.filter;}};
      const dismiss=textNode('button','notification-dismiss','');dismiss.type='button';dismiss.title='Delete notification';dismiss.setAttribute('aria-label','Delete notification: '+event.title);dismiss.append(icon('x'));
      dismiss.onclick=()=>{dismissNotifications([event.id]);const next=list.querySelector('.notification-dismiss');(next||el('notification-all')).focus({preventScroll:true});};
      item.append(row,dismiss);list.append(item);
    }
  }
  async function refresh(){
    if(!user||feedLoading)return;
    const current=generation;feedLoading=true;feedError=false;buildAlerts();renderFeed();
    try{
      const rows=await api('GET','/api/notifications');
      if(current!==generation)return;
      if(!Array.isArray(rows))throw Error('Invalid notifications');
      serverAlerts=rows.filter(row=>row.id&&['settings','units','list'].includes(row.target));feedLoaded=true;
    }catch(e){if(current===generation)feedError=true;}
    finally{if(current===generation){feedLoading=false;buildAlerts();renderFeed();}}
  }
  function stop(){
    generation++;renderSignature=null;clearInterval(timer);timer=null;events=[];serverAlerts=[];feedLoaded=false;feedLoading=false;feedError=false;readIds=new Set();dismissedIds=new Set();filter='all';closePanel(false);renderFeed();
  }
  function start(){stop();readIds=restoreRead();dismissedIds=restoreDismissed();refresh();timer=setInterval(()=>{if(!document.hidden&&navigator.onLine)refresh();},30000);}
  function closePanel(focus=false){
    if(!opened)return;
    const [trigger,panel]=panels[opened];opened=null;
    el(trigger).setAttribute('aria-expanded','false');el(panel).classList.add('hidden');if(focus)el(trigger).focus();
  }
  function togglePanel(name){
    if(opened===name){closePanel(true);return;}
    closePanel();opened=name;
    const [trigger,panel]=panels[name];el(trigger).setAttribute('aria-expanded','true');el(panel).classList.remove('hidden');
    if(name==='notifications'){renderFeed();refresh();}
    el(panel).querySelector('button:not(:disabled)')?.focus({preventScroll:true});
  }
  for(const [name,[trigger]] of Object.entries(panels))el(trigger).addEventListener('click',()=>togglePanel(name));
  document.querySelectorAll('[data-close-header]').forEach(button=>button.addEventListener('click',()=>closePanel(true)));
  document.addEventListener('pointerdown',event=>{if(opened&&!event.target.closest('.header-panel,#header-export,#header-notifications,.oil-confirm-dialog'))closePanel();});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&opened&&!document.querySelector('dialog[open]')){event.preventDefault();closePanel(true);}});
  document.addEventListener('oillog-screen',()=>closePanel());
  document.addEventListener('oillog-auth',event=>event.detail?start():stop());
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&user)refresh();});
  window.addEventListener('online',refresh);
  window.addEventListener('storage',event=>{if(user&&(event.key===key()||event.key===dismissKey())){readIds=restoreRead();dismissedIds=restoreDismissed();renderFeed();}});
  el('notification-read').addEventListener('click',()=>{visibleEvents().forEach(row=>readIds.add(row.id));saveRead();renderFeed();});
  el('notification-all').addEventListener('click',()=>{filter='all';renderFeed();});
  el('notification-unread').addEventListener('click',()=>{filter='unread';renderFeed();});
  el('notification-clear').addEventListener('click',async()=>{
    const snapshot=visibleEvents().map(event=>event.id),current=generation;if(!snapshot.length)return;
    const ok=await oilConfirm('These alerts will be removed from this notification center. Records and activity will not be deleted.',{title:'Delete all notifications?',confirm:'Delete all',danger:true});
    if(ok&&current===generation){dismissNotifications(snapshot);el('notification-all').focus({preventScroll:true});}
  });
  document.addEventListener('oillog-sync',()=>{if(user){buildAlerts();renderFeed();}});
  // Use a real CSV export with spreadsheet formula injection protection.
  function csvCell(value){
    let str=String(value??'');if(/^[\s\uFEFF]*[=+@-]/.test(str)||/^[\t\r\n]/.test(str))str="'"+str;
    return '"'+str.replaceAll('"','""')+'"';
  }
  function exportUnits(){
    const rows=unitDirectory(entries,unitProfiles,serviceIntervals);
    if(!rows.length){toast('No units to export');return;}
    const names={unknown:'Unknown',ok:'Within interval',warn:'Due soon',over:'Overdue'};
    const records=[['Unit','Equipment','Last service','Last reading','Current reading','Next service at','Measurement','Status'],...rows.map(row=>[row.unit,typeLabel(row.type),row.last?.date,row.lastReading,row.current,row.next,row.measure,names[row.status]])];
    const blob=new Blob(['\uFEFF',records.map(row=>row.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
    const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='oillog-units_'+chicagoTodayISO()+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('Unit directory downloaded');
  }
  document.querySelectorAll('[data-export]').forEach(button=>button.addEventListener('click',async()=>{
    if(exportBusy)return;exportBusy=true;closePanel(true);
    el('header-export').disabled=true;
    try{
      if(button.dataset.export==='all')await exportXLSX([...entries]);
      else if(button.dataset.export==='filtered')await exportXLSX();
      else if(button.dataset.export==='units')exportUnits();
      else shareList();
    }catch(e){toast('Export could not be completed. Please try again.');}
    finally{exportBusy=false;el('header-export').disabled=false;}
  }));
  if(user&&document.body.classList.contains('is-authed'))start();
})();
