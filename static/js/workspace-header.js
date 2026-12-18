(() => {
  const el=id=>document.getElementById(id);
  if(!el('workspace-header'))return;
  const panels={export:['header-export','export-panel'],notifications:['header-notifications','notification-panel']};
  let opened=null, events=[],readThrough=null, feedError=false, feedLoading=false, feedLoaded=false, generation=0, exportBusy=false, timer=null;
  const key=()=> 'oillog_notification_read_v1_'+(user?.id||user?.username||'guest');
  const timestamp=row=>Number(row.timestamp)||0;
  const newest=()=>events.reduce((max,event)=>Math.max(max,timestamp(event)),0);
  const unreadCount=()=>events.filter(row=>timestamp(row)>(readThrough??Infinity)).length;
  function saveRead(){try{localStorage.setItem(key(),String(readThrough));}catch(e){}}
  function restoreRead(){try{const v=localStorage.getItem(key());return v===null?null:Number(v)||0;}catch(e){return null;}}
  function textNode(tag,className,text){const node=document.createElement(tag);node.className=className;node.textContent=text;return node;}
  function icon(name){const node=textNode('span','ph ph-'+name,'');node.setAttribute('aria-hidden','true');return node;}
  function renderFeed(){
    const badge=el('notification-badge'),count=unreadCount(),list=el('notification-list');
    badge.textContent=count>29?'30':String(count);badge.classList.toggle('hidden',!count);
    el('header-notifications').setAttribute('aria-label',count?'Notifications, '+count+' unread':'Notifications');
    el('notification-read').disabled=count===0;
    if(opened!=='notifications')return;
    list.replaceChildren();
    if(!feedLoaded&&feedLoading){list.innerHTML=loadingRows(4);return;}
    if(feedError){const note=textNode('div','notification-message','Could not refresh notifications.');const retry=textNode('button','header-text-action','Retry');retry.type='button';retry.onclick=refresh;note.append(retry);list.append(note);}
    if(!events.length&&!feedError){const empty=textNode('div','notification-message','No recent notifications.');empty.prepend(icon('bell-slash'));list.append(empty);}
    for(const event of events){
      const action=['added','edited','deleted','deleted_all'].includes(event.action)?event.action:'other';
      const row=textNode('div','notification-row'+(timestamp(event)>(readThrough??Infinity)?' unread':''),'');
      const symbol=icon(activityActionIcon(action));symbol.classList.add('notification-icon','notification-'+action);
      const body=textNode('div','notification-body','');
      body.append(textNode('strong','notification-title',event.description||activityActionLabel(action)),textNode('small','notification-meta',(event.user||'Unknown')+' · '+formatActivityTime(event.timestamp)));
      row.append(symbol,body);if(timestamp(event)>(readThrough??Infinity))row.append(textNode('span','notification-unread-dot',''));
      list.append(row);
    }
  }
  async function refresh(){
    if(!user||feedLoading)return;
    const current=generation;feedLoading=true;feedError=false;renderFeed();
    try{
      const rows=await api('GET','/api/notifications');
      if(current!==generation)return;
      if(!Array.isArray(rows))throw Error('Invalid notifications');
      events=rows;feedLoaded=true;
      // Existing history is visible but should not create a flood of unread alerts.
      if(readThrough===null){readThrough=newest();saveRead();}
    }catch(e){if(current===generation)feedError=true;}
    finally{if(current===generation){feedLoading=false;renderFeed();}}
  }
  function stop(){
    generation++;clearInterval(timer);timer=null;events=[];feedLoaded=false;feedLoading=false;feedError=false;readThrough=null;closePanel(false);renderFeed();
  }
  function start(){stop();readThrough=restoreRead();refresh();timer=setInterval(()=>{if(!document.hidden&&navigator.onLine)refresh();},30000);}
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
  document.addEventListener('pointerdown',event=>{if(opened&&!event.target.closest('.header-panel,#header-export,#header-notifications'))closePanel();});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&opened){event.preventDefault();closePanel(true);}});
  document.addEventListener('oillog-screen',()=>closePanel());
  document.addEventListener('oillog-auth',event=>event.detail?start():stop());
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&user)refresh();});
  window.addEventListener('online',refresh);
  window.addEventListener('storage',event=>{if(user&&event.key===key()){readThrough=restoreRead();renderFeed();}});
  el('notification-read').addEventListener('click',()=>{readThrough=Math.max(readThrough||0,newest());saveRead();renderFeed();});
  el('notification-activity').addEventListener('click',()=>{closePanel();showScreen('activity');});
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
