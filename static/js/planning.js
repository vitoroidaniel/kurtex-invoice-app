/* OILLOG planning and reporting: one shared workspace, existing business data only. */
(() => {
'use strict';
const el=id=>document.getElementById(id);
if(!el('screen-maintenance')||!el('screen-reports'))return;
let maintFilter='all',reportPeriod='all',monthChoice='',maintSignature='',reportSignature='',editor=null,editorFocus=null;
let reportRows=[],reportGroups=[],reportAgents=[],exporting=false;
const planOf=u=>u.profile?.maintenancePlan||null;
const confirmed=()=>{const waiting=new Set(readOfflineQueue().map(e=>String(e.id)));return entries.filter(e=>!waiting.has(String(e.id)));};
const unitKey=(u)=>u.type+'_'+String(u.unit).trim().toLowerCase();
function planState(u,today){
 const p=planOf(u);if(!p||!p.date)return 'none';
 if(u.last&&u.last.date>=p.date&&Number(u.last.createdAt||0)>Number(p.createdAt||0))return 'completed';
 return p.date<today?'late':'scheduled';
}
function planRows(records,profiles,intervals,today){
 return unitDirectory(records,profiles,intervals).map(u=>({...u,planState:planState(u,today)})).sort((a,b)=>{
  const rank=u=>u.planState==='late'?0:u.status==='over'?1:u.status==='warn'?2:u.planState==='scheduled'?3:u.status==='unknown'?4:5;
  return rank(a)-rank(b)||(planOf(a)?.date||'9999').localeCompare(planOf(b)?.date||'9999')||a.unit.localeCompare(b.unit,undefined,{numeric:true});
 });
}
function maintMatch(u,filter){return filter==='all'||(filter==='scheduled'&&['scheduled','late'].includes(u.planState))||(filter==='over'&&(u.status==='over'||u.planState==='late'))||(filter==='warn'&&u.status==='warn')||(filter==='unknown'&&u.status==='unknown');}
function selectTabs(selector,value,attr){document.querySelectorAll(selector).forEach(b=>{const active=b.dataset[attr]===value;b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});}
function reading(n,measure){return n===null||n===undefined?'—':Number(n).toLocaleString('en-US')+' '+unitSuffix(measure);}
function dueLabel(u){return {over:'Overdue',warn:'Due soon',ok:'Within interval',unknown:'Needs reading'}[u.status];}
function formatPlanDate(iso){return new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeZone:'UTC'}).format(new Date(iso+'T00:00:00Z'));}
function planLabel(u){const p=planOf(u);return !p?'Not scheduled':u.planState==='completed'?'Completed':u.planState==='late'?'Missed · '+formatPlanDate(p.date):formatPlanDate(p.date);}
function unitAttrs(u){return 'data-unit="'+escapeHtml(u.unit)+'" data-equipment="'+u.type+'"';}
function renderMaintenance(){
 const box=el('maintenance-results'),q=el('maintenance-query').value.trim().toLowerCase(),type=el('maintenance-type').value,today=chicagoTodayISO();
 const all=planRows(confirmed(),unitProfiles,serviceIntervals,today).filter(u=>(type==='all'||u.type===type)&&u.unit.toLowerCase().includes(q));
 const rows=all.filter(u=>maintMatch(u,maintFilter));
 selectTabs('[data-maint-filter]',maintFilter,'maintFilter');
 for(const f of ['scheduled','over','warn','unknown'])setCount('maint-count-'+f,all.filter(u=>maintMatch(u,f)).length);
 el('maintenance-count').textContent=rows.length+' '+(rows.length===1?'unit':'units');
 const sig=JSON.stringify([q,type,maintFilter,today,rows]);if(sig===maintSignature&&box.firstChild)return;maintSignature=sig;animateResults(box);
 if(!rows.length){box.innerHTML='<div class="table-empty"><span class="ph ph-calendar-check"></span><p>No matching units</p><small>Choose a different filter or add an oil change.</small></div>';return;}
 const history=u=>'<button type="button" class="table-unit-link unit-history-link" data-plan-action="history" '+unitAttrs(u)+'>#'+escapeHtml(u.unit)+'</button>';
 const plan=u=>'<button type="button" class="planner-text-action '+(u.planState==='late'?'planning-danger':'')+'" data-plan-action="plan" '+unitAttrs(u)+'>'+escapeHtml(planLabel(u))+'</button>'+(planOf(u)?.note?'<small class="planning-note">'+escapeHtml(planOf(u).note)+'</small>':'');
 const current=u=>'<button type="button" class="planner-text-action" data-plan-action="reading" '+unitAttrs(u)+'>'+escapeHtml(u.current===null?'Update reading':reading(u.current,u.measure))+'</button>';
 const state=u=>'<span class="unit-service-state status-'+u.status+'"><span></span>'+dueLabel(u)+'</span>';
 const log=u=>'<button type="button" class="planner-icon" title="Log oil change" aria-label="Log oil change for '+escapeHtml(u.unit)+'" data-plan-action="log" '+unitAttrs(u)+'><span class="ph ph-plus-circle" aria-hidden="true"></span></button>';
 if(isDesktop())box.innerHTML='<div class="table-wrap"><table class="data units-data planning-data"><thead><tr><th>Unit</th><th>Type</th><th>Last service</th><th>Current reading</th><th>Next service at</th><th>Service status</th><th>Appointment</th><th></th></tr></thead><tbody>'+rows.map(u=>'<tr><td>'+history(u)+'</td><td>'+typeLabel(u.type)+'</td><td>'+escapeHtml(u.last?.date||'—')+'</td><td>'+current(u)+'</td><td>'+reading(u.next,u.measure)+'</td><td>'+state(u)+'</td><td>'+plan(u)+'</td><td>'+log(u)+'</td></tr>').join('')+'</tbody></table></div>';
 else box.innerHTML=rows.map(u=>'<div class="mobile-unit-row planning-mobile-row"><div class="unit-row-top">'+history(u)+state(u)+log(u)+'</div><div>'+typeLabel(u.type)+' · Last '+escapeHtml(u.last?.date||'—')+'</div><div class="planner-mobile-detail"><span>Current '+current(u)+'</span><span>Next '+reading(u.next,u.measure)+'</span></div><div>Appointment '+plan(u)+'</div></div>').join('');
}
function activeUnit(button){return planRows(confirmed(),unitProfiles,serviceIntervals,chicagoTodayISO()).find(u=>u.type===button.dataset.equipment&&u.unit.toLowerCase()===button.dataset.unit.toLowerCase());}
function reportBounds(period,today,month){
 if(period==='all')return ['',''];
 if(period==='custom'&&/^\d{4}-\d{2}$/.test(month)){const first=new Date(month+'-01T00:00:00Z'),end=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0));return [month+'-01',utcISODate(end)];}
 const day=new Date(today+'T00:00:00Z');
 if(period==='week'){day.setUTCDate(day.getUTCDate()-(day.getUTCDay()+6)%7);return [utcISODate(day),today];}
 if(period==='previous'){const first=new Date(Date.UTC(day.getUTCFullYear(),day.getUTCMonth()-1,1)),end=new Date(Date.UTC(day.getUTCFullYear(),day.getUTCMonth(),0));return [utcISODate(first),utcISODate(end)];}
 return [today.slice(0,7)+'-01',today];
}
function validReportDate(value){if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.getTime())&&utcISODate(d)===value;}
function reportStats(records,type,from,to){
 const rows=records.filter(e=>['T','R'].includes(e.type)&&String(e.unit||'').trim()&&validReportDate(e.date)&&(type==='all'||e.type===type)&&(!from||e.date>=from)&&(!to||e.date<=to));
 const units=new Set(rows.map(unitKey)),trucks=new Set(rows.filter(e=>e.type==='T').map(unitKey)),reefers=new Set(rows.filter(e=>e.type==='R').map(unitKey));
 const agents=new Map(),months=new Map(),equipment={T:0,R:0};
 for(const row of rows){const agent=String(row.addedBy||'Unknown'),month=row.date.slice(0,7);agents.set(agent,(agents.get(agent)||0)+1);months.set(month,(months.get(month)||0)+1);equipment[row.type]++;}
 return {rows,units:units.size,trucks:trucks.size,reefers:reefers.size,agents:[...agents].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])),months:[...months].sort((a,b)=>a[0].localeCompare(b[0])),equipment};
}
function monthLabel(m){return new Intl.DateTimeFormat('en-US',{month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(m+'-01T00:00:00Z'));}
function renderReports(){
 const source=confirmed(),type=el('reports-type').value,month=el('reports-month'),months=[...new Set(source.map(e=>String(e.date||'').slice(0,7)).filter(m=>/^\d{4}-(0[1-9]|1[0-2])$/.test(m)))].sort().reverse();
 const monthSig=months.join(',');if(month.dataset.months!==monthSig){
  month.dataset.months=monthSig;month.replaceChildren(new Option('Choose month',''),...months.map(m=>new Option(monthLabel(m),m)));
  // Existing custom selects build option rows once; rebuild when options change.
  if(month.closest('.custom-select')){const wrapper=month.closest('.custom-select');wrapper.before(month);wrapper.remove();enhanceWorkspaceSelect(month);}
 }
 month.value=monthChoice;syncWorkspaceSelect(month);
 selectTabs('[data-report-period]',reportPeriod,'reportPeriod');
 const [from,to]=reportBounds(reportPeriod,chicagoTodayISO(),monthChoice),stats=reportStats(source,type,from,to);reportRows=stats.rows;reportAgents=stats.agents;
 for(const [id,v] of Object.entries({total:stats.rows.length,units:stats.units,trucks:stats.trucks,reefers:stats.reefers}))setCount('report-'+id,v);
 el('report-export').disabled=exporting||!stats.rows.length;
 const daily=reportPeriod!=='all',byDate=new Map();
 if(daily){for(const r of stats.rows)byDate.set(r.date,(byDate.get(r.date)||0)+1);reportGroups=[...byDate].sort((a,b)=>a[0].localeCompare(b[0]));}
 else reportGroups=stats.months;
 const sig=JSON.stringify([reportPeriod,monthChoice,type,reportGroups,stats.equipment,stats.agents]);if(sig===reportSignature&&el('report-trend').firstChild)return;reportSignature=sig;
 el('report-trend-period').textContent=daily?'By service date':'By month';
 const max=Math.max(1,...reportGroups.map(g=>g[1])),bars=reportGroups.map(([label,count])=>'<div class="report-bar-row"><span>'+escapeHtml(daily?formatDate(label):monthLabel(label))+'</span><div class="report-bar-track"><div class="report-bar" style="width:'+count/max*100+'%"></div></div><strong>'+count+'</strong></div>');
 el('report-trend').innerHTML=bars.length?'<div class="report-bars">'+bars.join('')+'</div>':'<div class="report-empty">No oil changes for this period.</div>';
 const total=stats.rows.length,t=stats.equipment.T,r=stats.equipment.R,ratio=total?t/total*100:0;
 el('report-equipment').innerHTML='<div class="equipment-report"><div class="equipment-meter"><i style="width:'+ratio+'%"></i><i style="width:'+(total?100-ratio:0)+'%"></i></div><div><span><i class="equipment-key trucks"></i>Truck oil changes</span><strong>'+t+'</strong></div><div><span><i class="equipment-key reefers"></i>Reefer oil changes</span><strong>'+r+'</strong></div></div>';
 el('report-agents-count').textContent=stats.agents.length+' '+(stats.agents.length===1?'agent':'agents');
 el('report-agents').innerHTML=stats.agents.length?'<div class="table-wrap"><table class="data planning-data"><thead><tr><th>Agent</th><th>Oil changes</th><th>Share</th></tr></thead><tbody>'+stats.agents.map(([name,count])=>'<tr><td>'+escapeHtml(name)+'</td><td>'+count+'</td><td>'+Math.round(count/total*100)+'%</td></tr>').join('')+'</tbody></table></div>':'<div class="report-empty">No records in this period.</div>';
 animateResults(el('report-trend'));
}
async function exportReport(){
 const btn=el('report-export');if(btn.disabled||exporting)return;exporting=true;btn.disabled=true;
 try{
  const rows=[...reportRows],groups=[...reportGroups],agents=[...reportAgents],wb=new ExcelJS.Workbook();
  const summary=wb.addWorksheet('Summary');summary.addRows([['OILLOG report',''],['Oil changes',rows.length],['Unique units',new Set(rows.map(unitKey)).size],['Truck oil changes',rows.filter(r=>r.type==='T').length],['Reefer oil changes',rows.filter(r=>r.type==='R').length],[],['Period','Oil changes'],...groups]);summary.columns=[{width:28},{width:18}];
  const detail=wb.addWorksheet('Records');detail.addRows([['Service date','Equipment','Unit','Reading','Measure','Agent'],...rows.map(r=>[r.date,typeLabel(r.type),String(r.unit),Number(r.value),unitSuffix(r.unitOfValue),String(r.addedBy||'Unknown')])]);detail.columns=[{width:15},{width:15},{width:17},{width:15},{width:12},{width:24}];
  const agentSheet=wb.addWorksheet('Agents');agentSheet.addRows([['Agent','Oil changes'],...agents]);agentSheet.columns=[{width:28},{width:16}];
  for(const sheet of [summary,detail,agentSheet]){sheet.getRow(1).font={bold:true};sheet.views=[{state:'frozen',ySplit:1}];}
  const data=await wb.xlsx.writeBuffer(),url=URL.createObjectURL(new Blob([data],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));const a=document.createElement('a');a.href=url;a.download='oillog-report-'+chicagoTodayISO()+'.xlsx';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('Report downloaded');
 }catch(e){toast('Report export failed. Try again.');}finally{exporting=false;btn.disabled=!reportRows.length;}
}
function closeEditor(){if(!editor)return;const d=editor;editor=null;d.close();d.remove();if(editorFocus?.isConnected)editorFocus.focus({preventScroll:true});editorFocus=null;}
function openEditor(u,mode){
 if(editor||!navigator.onLine){if(!navigator.onLine)toast('Connect to update maintenance');return;}
 editorFocus=document.activeElement;const d=document.createElement('dialog');d.className='oil-confirm-dialog planning-dialog';editor=d;const p=planOf(u),today=chicagoTodayISO();
 d.innerHTML='<form><div class="oil-dialog-heading"><h2></h2><button type="button" data-close aria-label="Close">×</button></div><p></p><div class="planning-edit-fields"></div><div role="status" class="planner-feedback"></div><div class="oil-dialog-actions"><button type="button" data-close>Cancel</button><button type="button" class="planning-remove hidden">Remove plan</button><button type="submit" class="oil-dialog-confirm">Save</button></div></form>';
 d.querySelector('h2').textContent=(mode==='plan'?'Plan service':'Update reading')+' · #'+u.unit;d.querySelector('p').textContent=typeLabel(u.type);d.setAttribute('aria-label',d.querySelector('h2').textContent);
 const fields=d.querySelector('.planning-edit-fields');let selected=p?.date||today,view=new Date(selected.slice(0,7)+'-01T00:00:00Z');
 if(mode==='plan'){
  if(u.planState==='completed'){selected=today;view=new Date(today.slice(0,7)+'-01T00:00:00Z');}
  fields.innerHTML='<label>Appointment date</label><button type="button" class="planner-date-trigger" aria-expanded="false"><span class="ph ph-calendar"></span><span></span><span class="ph ph-caret-down"></span></button><div class="planner-calendar hidden"><div class="planner-calendar-heading"><button type="button" data-month="-1" aria-label="Previous month">‹</button><strong></strong><button type="button" data-month="1" aria-label="Next month">›</button></div><div class="planner-calendar-week"> <span>M</span><span>T</span><span>W</span><span>T</span><span>F</span><span>S</span><span>S</span></div><div class="planner-calendar-grid"></div></div><label>Notes (optional)<textarea maxlength="240" rows="2" placeholder="Shop, appointment or instructions"></textarea></label>';
  const trigger=fields.querySelector('.planner-date-trigger'),calendar=fields.querySelector('.planner-calendar'),grid=fields.querySelector('.planner-calendar-grid');
  function draw(){trigger.children[1].textContent=formatPlanDate(selected);calendar.querySelector('strong').textContent=monthLabel(utcISODate(view).slice(0,7));const {offset,days}=workspaceMonthDays(view);grid.replaceChildren();for(let i=0;i<offset;i++)grid.append(document.createElement('span'));for(let i=1;i<=days;i++){const iso=utcISODate(new Date(Date.UTC(view.getUTCFullYear(),view.getUTCMonth(),i))),b=document.createElement('button');b.type='button';b.textContent=i;b.disabled=iso<today&&iso!==p?.date;b.classList.toggle('selected',iso===selected);b.setAttribute('aria-label',iso);b.setAttribute('aria-pressed',String(iso===selected));b.onclick=()=>{selected=iso;calendar.classList.add('hidden');trigger.setAttribute('aria-expanded','false');draw();trigger.focus();};grid.append(b);}}
  trigger.onclick=()=>{const hidden=calendar.classList.toggle('hidden');trigger.setAttribute('aria-expanded',String(!hidden));draw();};
  calendar.querySelectorAll('[data-month]').forEach(b=>b.onclick=()=>{view.setUTCMonth(view.getUTCMonth()+Number(b.dataset.month));draw();});draw();fields.querySelector('textarea').value=p?.note||'';
  const remove=d.querySelector('.planning-remove');remove.classList.toggle('hidden',!p);remove.onclick=async()=>{if(remove.disabled)return;if(!await oilConfirm('Remove this scheduled appointment? Service records will remain unchanged.',{title:'Remove plan?',confirm:'Remove',danger:true}))return;remove.disabled=true;try{await api('POST','/api/maintenance/plan',{type:u.type,unit:u.unit,cancel:true});closeEditor();await doSync();toast('Appointment removed');}catch(e){d.querySelector('.planner-feedback').textContent='Could not remove appointment.';remove.disabled=false;}};
 }else{fields.innerHTML='<label>Current '+(u.measure==='mi'?'mileage':'engine hours')+'<input type="number" min="0" max="1000000000" step="1" required inputmode="numeric"></label>';fields.querySelector('input').value=u.current??'';}
 d.querySelectorAll('[data-close]').forEach(b=>b.onclick=closeEditor);d.addEventListener('cancel',e=>{e.preventDefault();closeEditor();});
 d.querySelector('form').onsubmit=async e=>{e.preventDefault();const btn=d.querySelector('[type=submit]');if(btn.disabled)return;btn.disabled=true;try{if(mode==='plan')await api('POST','/api/maintenance/plan',{type:u.type,unit:u.unit,date:selected,note:fields.querySelector('textarea').value});else await api('POST','/api/units/'+encodeURIComponent(u.type+'_'+u.unit),{currentValue:Number(fields.querySelector('input').value)});closeEditor();await doSync();toast(mode==='plan'?'Service scheduled':'Reading updated');}catch(err){d.querySelector('.planner-feedback').textContent='Could not save: '+String(err.message||'try again').replaceAll('_',' ');btn.disabled=false;}};
 document.body.append(d);d.showModal();
}
document.querySelectorAll('[data-maint-filter]').forEach(b=>b.onclick=()=>{maintFilter=b.dataset.maintFilter;renderMaintenance();});
el('maintenance-query').oninput=renderMaintenance;el('maintenance-type').onchange=renderMaintenance;el('maintenance-reset').onclick=()=>{maintFilter='all';el('maintenance-query').value='';el('maintenance-type').value='all';syncWorkspaceSelect(el('maintenance-type'));renderMaintenance();};
el('maintenance-results').onclick=async e=>{const b=e.target.closest('[data-plan-action]');if(!b)return;const u=activeUnit(b);if(!u)return;const a=b.dataset.planAction;if(a==='history')showUnitHistory(u.unit,u.type);else if(a==='plan'||a==='reading')openEditor(u,a);else if(a==='log'){if((el('f-unit').value||el('f-value').value)&&!await oilConfirm('Replace the current unsaved entry with this unit?',{title:'Start new oil change?',confirm:'Continue'}))return;showScreen('add');selectType(u.type);el('f-unit').value=u.unit;el('f-value').value='';el('f-date').value=chicagoTodayISO();updateWorkspaceDateLabels();el('f-value').focus();}};
document.querySelectorAll('[data-report-period]').forEach(b=>b.onclick=()=>{reportPeriod=b.dataset.reportPeriod;monthChoice='';renderReports();});
el('reports-month').onchange=()=>{monthChoice=el('reports-month').value;reportPeriod=monthChoice?'custom':'all';renderReports();};el('reports-type').onchange=renderReports;el('report-export').onclick=exportReport;
window.renderPlanningScreen=name=>{if(name==='maintenance')renderMaintenance();else if(name==='reports')renderReports();};
document.addEventListener('oillog-sync',()=>{for(const name of ['maintenance','reports'])if(el('screen-'+name).classList.contains('active'))window.renderPlanningScreen(name);});
const more=el('more-nav'),menu=el('mobile-more');if(more&&menu){const close=()=>{menu.classList.add('hidden');more.setAttribute('aria-expanded','false');};more.onclick=()=>{more.setAttribute('aria-expanded',String(!menu.classList.toggle('hidden')));};document.addEventListener('pointerdown',e=>{if(!e.target.closest('#mobile-more,#more-nav'))close();});document.addEventListener('keydown',e=>{if(e.key==='Escape')close();});document.addEventListener('oillog-screen',e=>{close();const active=['reports','activity','settings'].includes(e.detail);more.classList.toggle('active',active);if(active)more.setAttribute('aria-current','page');else more.removeAttribute('aria-current');menu.querySelectorAll('[data-screen]').forEach(b=>b.classList.toggle('active',b.dataset.screen===e.detail));});}
})();
