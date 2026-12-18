/* Native dialog element provides focus trapping, escaping, and accessible modal semantics. */
(() => {
 let active=null;
 window.oilDialog=({title,message='',confirm='Confirm',danger=false,alternate='',inputLabel='',expected='',variant=''})=>new Promise(resolve=>{
   if(active){resolve(null);return;}
   const box=document.createElement('dialog');box.className='oil-confirm-dialog';
   box.innerHTML='<form method="dialog"><div class="oil-dialog-heading"><h2 id="oil-dialog-title"></h2><button type="button" class="oil-dialog-close" aria-label="Close">×</button></div><p id="oil-dialog-message"></p><div class="oil-dialog-input hidden"><label></label><input type="text" autocomplete="off" spellcheck="false"></div><div class="oil-dialog-actions"><button type="button" class="oil-dialog-cancel">Cancel</button><button type="button" class="oil-dialog-alt hidden"></button><button type="button" class="oil-dialog-confirm"></button></div></form>';
   box.setAttribute('aria-labelledby','oil-dialog-title');box.setAttribute('aria-describedby','oil-dialog-message');
   const q=s=>box.querySelector(s),previous=document.activeElement;
   q('h2').textContent=title;q('p').textContent=message;
   const ok=q('.oil-dialog-confirm'),alt=q('.oil-dialog-alt'),inp=q('input'),cancel=q('.oil-dialog-cancel');
   ok.textContent=confirm;if(danger)ok.classList.add('danger');
   if(alternate){alt.textContent=alternate;alt.classList.remove('hidden');}
   if(variant==='account-exit'&&alternate&&!inputLabel){
     box.classList.add('account-exit-dialog');
     // Use two distinct choices rather than three crowded footer actions.
     const makeChoice=(button,icon,label,detail)=>{
       button.replaceChildren();
       const symbol=document.createElement('span');symbol.className='ph ph-'+icon+' account-exit-icon';symbol.setAttribute('aria-hidden','true');
       const copy=document.createElement('span');copy.className='account-exit-copy';
       const heading=document.createElement('strong');heading.textContent=label;
       const description=document.createElement('small');description.textContent=detail;copy.append(heading,description);
       const arrow=document.createElement('span');arrow.className='ph ph-caret-right account-exit-arrow';arrow.setAttribute('aria-hidden','true');
       button.append(symbol,copy,arrow);
     };
     makeChoice(alt,'users',alternate,'Keep remembered access and return to account selection.');
     makeChoice(ok,'sign-out',confirm,'Revoke this saved session. Password and 2FA will be required again.');
     cancel.textContent='Cancel';box.removeAttribute('aria-describedby');
     q('#oil-dialog-message').classList.add('hidden');
     q('.oil-dialog-actions').replaceChildren(alt,ok,cancel);
   }
   if(inputLabel){q('.oil-dialog-input').classList.remove('hidden');q('label').textContent=inputLabel;inp.setAttribute('aria-label',inputLabel);if(expected){ok.disabled=true;inp.addEventListener('input',()=>{ok.disabled=inp.value!==expected;});}}
   const finish=value=>{if(active!==box)return;active=null;box.close();box.remove();if(previous?.isConnected)previous.focus({preventScroll:true});resolve(value);};
   q('.oil-dialog-close').onclick=cancel.onclick=()=>finish(null);alt.onclick=()=>finish('alternate');ok.onclick=()=>finish(inputLabel?inp.value:'confirm');
   box.addEventListener('cancel',event=>{event.preventDefault();finish(null);});
   box.addEventListener('click',event=>{if(event.target===box){const r=box.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)finish(null);}});
   box.querySelector('form').addEventListener('submit',event=>{event.preventDefault();if(!ok.disabled)ok.click();});
   active=box;document.body.append(box);box.showModal();(inputLabel?inp:cancel).focus();
 });
 window.oilConfirm=async(message,options={})=>await window.oilDialog({title:options.title||'Confirm action',message,confirm:options.confirm||'Continue',danger:!!options.danger})==='confirm';
})();
