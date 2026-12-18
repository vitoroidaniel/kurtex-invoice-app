(() => {
 const box=document.getElementById('saved-account-picker'), form=document.getElementById('login-form');
 if(!box||!form)return;
 let generation=0,busy=false;
 function make(tag,cls,text){const n=document.createElement(tag);n.className=cls;n.textContent=text;return n;}
 function refreshForm(show){form.classList.toggle('hidden',!show);}
 async function choose(username){
   if(busy||mainLoginSubmit.disabled||mainMfaPending)return;busy=true;window.oillogChoosingAccount=true;
   for(const b of box.querySelectorAll('button'))b.disabled=true;
   try{await api('POST','/auth/accounts/choose',{username});location.reload();}
   catch(e){if(e.message==='saved_session_expired'){mainMfaScreen(false);showLoginError('saved_session_expired');refreshForm(true);document.getElementById('l-username').value=username;await load(true);}else showLoginError(e.message==='rate_limited'?'rate_limited':'network_error');}
   finally{busy=false;window.oillogChoosingAccount=false;for(const b of box.querySelectorAll('button'))b.disabled=false;}
 }
 async function load(keepForm=false){
   const epoch=++generation;
   if(!window.oillogAuthReady||mainMfaPending||document.body.classList.contains('is-authed'))return;
   try{
     const data=await api('GET','/auth/accounts');
     if(epoch!==generation||mainMfaPending||document.body.classList.contains('is-authed'))return;
     box.replaceChildren();const rows=data.accounts||[];
     box.classList.toggle('hidden',!rows.length);
     if(!rows.length){refreshForm(true);return;}
     box.append(make('h2','saved-account-heading','Choose an account'));
     for(const row of rows){
       const line=make('div','saved-account-row',''),pick=make('button','saved-account-choice','');pick.type='button';
       pick.append(make('span','saved-account-avatar',(row.name||row.username).slice(0,1).toUpperCase()));
       const name=make('span','saved-account-name','');name.append(make('strong','',row.name),make('small','',row.username+' · remembered'));pick.append(name,make('span','ph ph-caret-right',''));
       pick.onclick=()=>choose(row.username);
       const forget=make('button','saved-account-forget','');forget.type='button';forget.setAttribute('aria-label','Forget '+row.username);forget.title='Forget account';forget.append(make('span','ph ph-x',''));
       forget.onclick=async()=>{
         if(!await oilConfirm('This saved session will be revoked. You can sign in again with your password.',{title:'Forget account?',confirm:'Forget',danger:true}))return;
         try{await api('POST','/auth/accounts/forget',{username:row.username});await load();}catch(e){showLoginError('network_error');}
       };
       line.append(pick,forget);box.append(line);
     }
     const add=make('button','saved-account-add','Use another account');add.type='button';add.onclick=()=>{refreshForm(true);document.getElementById('l-username').focus();};box.append(add);
     refreshForm(keepForm);
   }catch(e){if(epoch===generation&&!mainMfaPending)refreshForm(true);}
 }
 document.addEventListener('oillog-screen',event=>{if(event.detail==='login')load();});
 document.addEventListener('oillog-auth',event=>{if(event.detail){generation++;box.classList.add('hidden');refreshForm(true);}else load();});
 document.addEventListener('oillog-auth-ready',()=>load());
 if(window.oillogAuthReady&&!document.body.classList.contains('is-authed'))load();
})();
