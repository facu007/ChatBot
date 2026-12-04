(() => {
  const script = document.currentScript;
  if (!script) return;
  const businessId = script.dataset.business;
  if (!businessId) { console.error('Nexo widget: falta data-business en el script.'); return; }
  const baseUrl = new URL(script.src).origin;
  const visitorKey = `nexo-visitor-${businessId}`;
  let visitorId;
  try {
    visitorId = sessionStorage.getItem(visitorKey);
    if (!visitorId) {
      visitorId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      sessionStorage.setItem(visitorKey, visitorId);
    }
  } catch { visitorId = `${Date.now()}-${Math.random().toString(36).slice(2)}`; }

  fetch(`${baseUrl}/api/public/${encodeURIComponent(businessId)}/config`).then(r => r.ok ? r.json() : null).then(config => {
    if (!config || !config.enabled || document.getElementById('nexo-assistant-widget')) return;
    mount(config);
  }).catch(() => console.warn('Nexo widget: no se pudo conectar con el servidor.'));

  function mount(config) {
    const host = document.createElement('div'); host.id = 'nexo-assistant-widget';
    const shadow = host.attachShadow({ mode: 'open' });
    const color = /^#[0-9a-f]{6}$/i.test(config.color || '') ? config.color : '#5968dc';
    shadow.innerHTML = `
      <style>
        *{box-sizing:border-box}
        .nexo-fab{position:fixed;z-index:2147483000;right:22px;bottom:22px;width:58px;height:58px;border:0;border-radius:50%;background:${color};color:#fff;box-shadow:0 8px 24px #17223a3d;cursor:pointer;font:600 23px system-ui;display:grid;place-items:center;transition:transform .18s}
        .nexo-fab:hover{transform:translateY(-2px)}
        .nexo-panel{position:fixed;z-index:2147483000;right:22px;bottom:92px;width:min(365px,calc(100vw - 28px));height:min(520px,calc(100vh - 120px));background:#fff;color:#1c2637;border:1px solid #e6eaf1;border-radius:16px;box-shadow:0 18px 55px #18243c35;display:none;overflow:hidden;font:14px/1.45 system-ui,-apple-system,'Segoe UI',sans-serif}
        .nexo-panel.open{display:flex;flex-direction:column}.nexo-head{background:${color};color:#fff;padding:15px 16px;display:flex;align-items:center;gap:10px}
        .nexo-avatar{width:33px;height:33px;border-radius:10px;background:#ffffff28;display:grid;place-items:center;font-size:17px}.nexo-head-copy{flex:1;min-width:0}
        .nexo-head-copy strong{display:block;font-size:14px}.nexo-head-copy small{font-size:11px;opacity:.8}.nexo-close{border:0;background:transparent;color:#fff;font-size:22px;cursor:pointer;padding:0 4px}
        .nexo-messages{padding:15px;flex:1;overflow:auto;display:flex;flex-direction:column;gap:10px;background:#fff}.nexo-msg{padding:10px 12px;border-radius:13px 13px 13px 4px;background:#f1f3f7;color:#465267;font-size:13px;max-width:88%;white-space:pre-wrap;overflow-wrap:anywhere}
        .nexo-msg.user{align-self:flex-end;border-radius:13px 13px 4px 13px;background:${color};color:#fff}.nexo-msg.error{background:#fff2e7;color:#8b612c}.nexo-typing{color:#8993a2;font-size:12px;padding:3px 2px}
        .nexo-form{display:flex;gap:8px;padding:11px;border-top:1px solid #edf0f4;background:#fff}.nexo-input{min-width:0;flex:1;border:1px solid #e3e7ee;border-radius:10px;padding:11px 12px;outline:none;font:13px system-ui}.nexo-input:focus{border-color:${color}}
        .nexo-send{border:0;border-radius:10px;background:${color};color:#fff;padding:0 13px;font-weight:600;cursor:pointer}.nexo-send:disabled{opacity:.55;cursor:wait}
        .nexo-lead-trigger{border:0;background:white;color:${color};font:600 11px system-ui;cursor:pointer;padding:6px 8px 9px}.nexo-lead-form{display:none;padding:11px;border-top:1px solid #edf0f4;background:#fbfcfe;gap:7px;grid-template-columns:1fr 1fr}
        .nexo-lead-form.open{display:grid}.nexo-lead-form input,.nexo-lead-form textarea{min-width:0;width:100%;border:1px solid #e2e7ee;border-radius:8px;padding:9px;font:12px system-ui}.nexo-lead-form textarea{grid-column:1/-1;resize:vertical;min-height:42px}
        .nexo-lead-form input[name=name],.nexo-lead-form button,.nexo-lead-form small{grid-column:1/-1}.nexo-lead-form button{border:0;border-radius:8px;background:${color};color:#fff;padding:9px;font:600 12px system-ui;cursor:pointer}.nexo-lead-form small{font:10px/1.4 system-ui;color:#8792a1}.nexo-lead-form button:disabled{opacity:.6}
        .nexo-powered{padding:6px 13px 9px;text-align:center;color:#9aa3af;font-size:10px;background:white}
        @media(max-width:500px){.nexo-fab{right:15px;bottom:15px;width:54px;height:54px}.nexo-panel{right:10px;bottom:78px;width:calc(100vw - 20px);height:min(560px,calc(100vh - 95px))}}
      </style>
      <section class="nexo-panel" role="dialog" aria-label="Chat con ${escapeAttr(config.assistantName)}" aria-modal="false">
        <header class="nexo-head"><div class="nexo-avatar">✣</div><div class="nexo-head-copy"><strong>${escapeHtml(config.assistantName)}</strong><small>${escapeHtml(config.businessName)}</small></div><button class="nexo-close" aria-label="Cerrar chat">×</button></header>
        <div class="nexo-messages" aria-live="polite"><div class="nexo-msg">${escapeHtml(config.greeting || `¡Hola! Soy ${config.assistantName}. ¿En qué te puedo ayudar?`)}</div></div>
        <form class="nexo-form"><input class="nexo-input" maxlength="2000" required placeholder="Escribí tu consulta…" autocomplete="off" /><button class="nexo-send" type="submit">Enviar</button></form>
        <button class="nexo-lead-trigger" type="button">Quiero que me contacten</button>
        <form class="nexo-lead-form"><input name="name" required maxlength="120" placeholder="Tu nombre" /><input name="phone" maxlength="100" placeholder="Teléfono" /><input name="email" type="email" maxlength="200" placeholder="Correo electrónico" /><textarea name="need" maxlength="1000" placeholder="¿En qué podemos ayudarte? (opcional)"></textarea><small>Compartimos tus datos con ${escapeHtml(config.businessName)} para que pueda responderte.</small><button type="submit">Enviar mis datos</button></form>
        <div class="nexo-powered">Atención en línea</div>
      </section><button class="nexo-fab" aria-label="Abrir chat">✣</button>`;
    document.body.appendChild(host);
    const panel=shadow.querySelector('.nexo-panel');const fab=shadow.querySelector('.nexo-fab');const close=shadow.querySelector('.nexo-close');
    const messages=shadow.querySelector('.nexo-messages');const form=shadow.querySelector('.nexo-form');const input=shadow.querySelector('.nexo-input');const send=shadow.querySelector('.nexo-send');
    const leadTrigger=shadow.querySelector('.nexo-lead-trigger');const leadForm=shadow.querySelector('.nexo-lead-form');let cursor=0;let pollTimer=null;let hasConversation=false;
    fab.addEventListener('click',()=>{panel.classList.add('open');fab.hidden=true;input.focus();if(hasConversation)startPolling();});
    close.addEventListener('click',()=>{panel.classList.remove('open');fab.hidden=false;fab.focus();if(pollTimer){clearInterval(pollTimer);pollTimer=null;}});
    leadTrigger.addEventListener('click',()=>{leadForm.classList.toggle('open');if(leadForm.classList.contains('open'))leadForm.elements.name.focus();});
    leadForm.addEventListener('submit',async event=>{
      event.preventDefault();const fd=new FormData(leadForm);const button=leadForm.querySelector('button');button.disabled=true;
      try{const response=await fetch(`${baseUrl}/api/public/${encodeURIComponent(businessId)}/leads`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:fd.get('name'),phone:fd.get('phone'),email:fd.get('email'),need:fd.get('need')})});const data=await safeJson(response);if(!response.ok)throw new Error(data.error||'No pudimos registrar tus datos.');leadForm.reset();leadForm.classList.remove('open');addMessage('Gracias. Enviamos tus datos al equipo del negocio para que pueda contactarte.','assistant');}
      catch(error){addMessage(error.message||'No pudimos registrar tus datos. Intentá de nuevo.','error');}finally{button.disabled=false;}
    });
    form.addEventListener('submit',async event=>{
      event.preventDefault();const message=input.value.trim();if(!message)return;
      addMessage(message,'user');input.value='';send.disabled=true;
      const typing=document.createElement('div');typing.className='nexo-typing';typing.textContent=`${config.assistantName} está escribiendo…`;messages.appendChild(typing);messages.scrollTop=messages.scrollHeight;
      try{
        const response=await fetch(`${baseUrl}/api/public/${encodeURIComponent(businessId)}/chat`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message,visitorId})});
        const data=await safeJson(response);typing.remove();if(!response.ok)throw new Error(data.error||'No pudimos enviar tu consulta.');
        cursor=data.cursor||cursor;hasConversation=true;addMessage(data.answer,'assistant');startPolling();
      }catch(error){typing.remove();addMessage(error.message||'No pudimos conectar. Intentá de nuevo en un momento.','error');}
      finally{send.disabled=false;input.focus();}
    });
    function startPolling(){if(pollTimer||!hasConversation||!panel.classList.contains('open'))return;pollTimer=setInterval(async()=>{if(!panel.classList.contains('open'))return;try{const response=await fetch(`${baseUrl}/api/public/${encodeURIComponent(businessId)}/conversations/${encodeURIComponent(visitorId)}/messages?after=${cursor}`);if(!response.ok)return;const data=await safeJson(response);cursor=data.cursor||cursor;for(const message of data.messages||[])addMessage(message.text,'assistant');}catch{}},7000);}
    async function safeJson(response){try{return await response.json();}catch{return {};}}
    function addMessage(text,type){const item=document.createElement('div');item.className=`nexo-msg ${type}`;item.textContent=text;messages.appendChild(item);messages.scrollTop=messages.scrollHeight;}
  }
  function escapeHtml(value){return String(value||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
  function escapeAttr(value){return escapeHtml(value).replace(/`/g,'&#96;');}
})();
