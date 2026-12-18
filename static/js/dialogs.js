/* Native dialog element provides focus trapping, escaping, and accessible modal semantics. */
(() => {
 let active=null;
 window.oilDialog=({title,message='',confirm='Confirm',danger=false,alternate='',inputLabel='',expected=''})=>new Promise(resolve=>{
   if(active){resolve(null);return;}
   const box=document.createElement('dialog');box.className='oil-confirm-dialog';
   box.innerHTML='<form method="dialog"><div class="oil-dialog-heading"><h2 id="oil-dialog-title"></h2><button type="button" class="oil-dialog-close" aria-label="Close">×</button></div><p id="oil-dialog-message"></p><div class="oil-dialog-input hidden"><label></label><input type="text" autocomplete="off" spellcheck="false"></div><div class="oil-dialog-actions"><button type="button" class="oil-dialog-cancel">Cancel</button><button type="button" class="oil-dialog-alt hidden"></button><button type="button" class="oil-dialog-confirm"></button></div></form>';
   box.setAttribute('aria-labelledby','oil-dialog-title');box.setAttribute('aria-describedby','oil-dialog-message');
   const q=s=>box.querySelector(s),previous=document.activeElement;
   q('h2').textContent=title;q('p').textContent=message;
   const ok=q('.oil-dialog-confirm'),alt=q('.oil-dialog-alt'),inp=q('input'),cancel=q('.oil-dialog-cancel');
   ok.textContent=confirm;if(danger)ok.classList.add('danger');
   if(alternate){alt.textContent=alternate;alt.classList.remove('hidden');}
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
