(() => {
  const script = document.currentScript;
  if (!script) return;
  const businessId = script.dataset.business;
  if (!businessId) { console.error('Nexo widget: falta data-business en el script.'); return; }
  const baseUrl = new URL(script.src).origin;
  const visitorKey = `nexo-visitor-${businessId}`;
  const activeKey = `nexo-active-${businessId}`;
  const proactiveKey = `nexo-proactive-${businessId}`;
  let visitorId;
  let hadPreviousChat = false;
  try {
    visitorId = sessionStorage.getItem(visitorKey);
    if (!visitorId) {
      visitorId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      sessionStorage.setItem(visitorKey, visitorId);
    }
    hadPreviousChat = sessionStorage.getItem(activeKey) === '1';
  } catch {
    visitorId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  fetch(`${baseUrl}/api/public/${encodeURIComponent(businessId)}/config`)
    .then(r => (r.ok ? r.json() : null))
    .then(config => {
      if (!config || !config.enabled || document.getElementById('nexo-assistant-widget')) return;
      mount(config);
    })
    .catch(() => console.warn('Nexo widget: no se pudo conectar con el servidor.'));

  function mount(config) {
    const host = document.createElement('div');
    host.id = 'nexo-assistant-widget';
    const shadow = host.attachShadow({ mode: 'open' });
    const color = /^#[0-9a-f]{6}$/i.test(config.color || '') ? config.color : '#348365';
    const side = config.widgetPosition === 'left' ? 'left' : 'right';
    const suggestions = Array.isArray(config.suggestions) ? config.suggestions.filter(Boolean).slice(0, 6) : [];
    const proactive = String(config.proactiveMessage || '').trim();
    let showProactive = Boolean(proactive);
    try { if (sessionStorage.getItem(proactiveKey) === '1') showProactive = false; } catch {}

    shadow.innerHTML = `
      <style>
        *{box-sizing:border-box}
        .nexo-fab{position:fixed;z-index:2147483000;${side}:22px;bottom:22px;width:58px;height:58px;border:0;border-radius:50%;background:${color};color:#fff;box-shadow:0 10px 26px #17223a3d;cursor:pointer;font:600 23px system-ui;display:grid;place-items:center;transition:transform .18s}
        .nexo-fab:hover{transform:translateY(-2px)}
        .nexo-proactive{position:fixed;z-index:2147482999;${side}:90px;bottom:29px;max-width:255px;background:#fff;color:#1b2c25;border:1px solid #e3ece6;border-radius:14px;padding:11px 30px 11px 13px;box-shadow:0 12px 32px #142d2424;font:12.5px/1.45 system-ui,-apple-system,'Segoe UI',sans-serif;cursor:pointer;animation:nexo-fade .25s ease-out}
        .nexo-proactive-close{position:absolute;top:6px;right:7px;border:0;background:transparent;color:#87968d;font-size:15px;cursor:pointer;line-height:1}
        @keyframes nexo-fade{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
        .nexo-panel{position:fixed;z-index:2147483000;${side}:22px;bottom:92px;width:min(380px,calc(100vw - 28px));height:min(560px,calc(100vh - 115px));background:#fff;color:#1c2637;border:1px solid #e4ebe6;border-radius:18px;box-shadow:0 20px 60px #142d2438;display:none;overflow:hidden;font:14px/1.45 system-ui,-apple-system,'Segoe UI',sans-serif}
        .nexo-panel.open{display:flex;flex-direction:column}
        .nexo-head{background:${color};color:#fff;padding:14px 16px;display:flex;align-items:center;gap:10px}
        .nexo-avatar{width:34px;height:34px;border-radius:11px;background:#ffffff28;display:grid;place-items:center;font-size:17px;flex:none}
        .nexo-head-copy{flex:1;min-width:0}
        .nexo-head-copy strong{display:block;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .nexo-head-copy small{font-size:11px;opacity:.88;display:flex;align-items:center;gap:5px}
        .nexo-dot{width:7px;height:7px;border-radius:50%;background:#b9f6ca;display:inline-block}
        .nexo-close{border:0;background:transparent;color:#fff;font-size:22px;cursor:pointer;padding:0 4px}
        .nexo-messages{padding:14px;flex:1;overflow:auto;display:flex;flex-direction:column;gap:10px;background:#fbfcfb}
        .nexo-msg{padding:10px 12px;border-radius:13px 13px 13px 4px;background:#eef2f0;color:#273830;font-size:13px;max-width:88%;white-space:pre-wrap;overflow-wrap:anywhere}
        .nexo-msg.user{align-self:flex-end;border-radius:13px 13px 4px 13px;background:${color};color:#fff}
        .nexo-msg.human{background:#e6f4ec;border:1px solid #cce7d7;color:#17372a}
        .nexo-msg.system{align-self:center;max-width:95%;background:#fff7e8;color:#855718;font-size:11.5px;border-radius:10px;text-align:center}
        .nexo-msg.error{background:#fff2e7;color:#8b612c}
        .nexo-msg-tag{display:block;font-size:10px;opacity:.7;margin-top:4px;font-weight:600}
        .nexo-typing{color:#7c8c83;font-size:12px;padding:3px 2px}
        .nexo-suggestions{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
        .nexo-chip{border:1px solid #d9e5dd;background:#fff;color:#2d483b;border-radius:999px;padding:6px 10px;font:12px system-ui;cursor:pointer;transition:.15s;text-align:left}
        .nexo-chip:hover{border-color:${color};color:${color};background:#f5faf7}
        .nexo-csat{display:none;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;background:#f5faf7;border-top:1px solid #e6efe9;font-size:11.5px;color:#415b4d}
        .nexo-csat.open{display:flex}
        .nexo-stars{display:flex;gap:3px}
        .nexo-star{border:0;background:transparent;font-size:17px;cursor:pointer;color:#c3d0c8;padding:0 2px;transition:transform .12s,color .12s}
        .nexo-star:hover,.nexo-star.active{color:#e6a31e;transform:scale(1.12)}
        .nexo-form{display:flex;gap:8px;padding:10px;border-top:1px solid #e8efea;background:#fff}
        .nexo-input{min-width:0;flex:1;border:1px solid #dce6df;border-radius:10px;padding:10px 12px;outline:none;font:13px system-ui}
        .nexo-input:focus{border-color:${color}}
        .nexo-send{border:0;border-radius:10px;background:${color};color:#fff;padding:0 13px;font-weight:600;cursor:pointer}
        .nexo-send:disabled{opacity:.55;cursor:wait}
        .nexo-actions{display:flex;justify-content:space-between;gap:6px;padding:4px 10px 8px;background:#fff;border-top:1px solid #f2f5f3}
        .nexo-action-btn{border:0;background:transparent;color:${color};font:600 11px system-ui;cursor:pointer;padding:4px 6px;border-radius:6px}
        .nexo-action-btn:hover{background:#f2f7f4}
        .nexo-action-btn:disabled{opacity:.5;cursor:default}
        .nexo-lead-form{display:none;padding:11px;border-top:1px solid #edf0f4;background:#fbfcfe;gap:7px;grid-template-columns:1fr 1fr}
        .nexo-lead-form.open{display:grid}
        .nexo-lead-form input,.nexo-lead-form textarea{min-width:0;width:100%;border:1px solid #dde7df;border-radius:8px;padding:8px 9px;font:12px system-ui}
        .nexo-lead-form textarea{grid-column:1/-1;resize:vertical;min-height:42px}
        .nexo-lead-form input[name=name],.nexo-lead-form button,.nexo-lead-form small{grid-column:1/-1}
        .nexo-lead-form button{border:0;border-radius:8px;background:${color};color:#fff;padding:9px;font:600 12px system-ui;cursor:pointer}
        .nexo-lead-form small{font:10px/1.4 system-ui;color:#7f8e86}
        .nexo-lead-form button:disabled{opacity:.6}
        .nexo-powered{padding:5px 13px 8px;text-align:center;color:#98a79f;font-size:10px;background:#fff}
        @media(max-width:500px){
          .nexo-fab{${side}:15px;bottom:15px;width:54px;height:54px}
          .nexo-proactive{${side}:78px;bottom:22px;max-width:calc(100vw - 96px)}
          .nexo-panel{${side}:10px;bottom:78px;width:calc(100vw - 20px);height:min(580px,calc(100vh - 95px))}
        }
      </style>
      ${showProactive ? `<div class="nexo-proactive" role="button" tabindex="0">${escapeHtml(proactive)}<button class="nexo-proactive-close" type="button" aria-label="Ocultar aviso">×</button></div>` : ''}
      <section class="nexo-panel" role="dialog" aria-label="Chat con ${escapeAttr(config.assistantName)}" aria-modal="false">
        <header class="nexo-head">
          <div class="nexo-avatar">✣</div>
          <div class="nexo-head-copy">
            <strong>${escapeHtml(config.assistantName)}</strong>
            <small><i class="nexo-dot"></i><span class="nexo-status-text">${escapeHtml(config.businessName)} · En línea</span></small>
          </div>
          <button class="nexo-close" aria-label="Cerrar chat">×</button>
        </header>
        <div class="nexo-messages" aria-live="polite">
          <div class="nexo-msg">${escapeHtml(config.greeting || `¡Hola! Soy ${config.assistantName}. ¿En qué te puedo ayudar?`)}</div>
          ${suggestions.length ? `<div class="nexo-suggestions">${suggestions.map(s => `<button type="button" class="nexo-chip" data-text="${escapeAttr(s)}">${escapeHtml(s)}</button>`).join('')}</div>` : ''}
        </div>
        <div class="nexo-csat">
          <span>¿Cómo fue la atención?</span>
          <div class="nexo-stars" role="group" aria-label="Calificar atención">
            ${[1, 2, 3, 4, 5].map(n => `<button type="button" class="nexo-star" data-rate="${n}" aria-label="${n} estrellas">★</button>`).join('')}
          </div>
        </div>
        <form class="nexo-form">
          <input class="nexo-input" maxlength="2000" required placeholder="Escribí tu consulta…" autocomplete="off" />
          <button class="nexo-send" type="submit">Enviar</button>
        </form>
        <div class="nexo-actions">
          <button class="nexo-action-btn nexo-human-trigger" type="button">Hablar con una persona</button>
          <button class="nexo-action-btn nexo-lead-trigger" type="button">Dejar mis datos</button>
        </div>
        <form class="nexo-lead-form">
          <input name="name" required maxlength="120" placeholder="Tu nombre" />
          <input name="phone" maxlength="100" placeholder="Teléfono" />
          <input name="email" type="email" maxlength="200" placeholder="Correo electrónico" />
          <textarea name="need" maxlength="1000" placeholder="¿En qué podemos ayudarte? (opcional)"></textarea>
          <small>Compartimos tus datos con ${escapeHtml(config.businessName)} para que pueda responderte.</small>
          <button type="submit">Enviar mis datos</button>
        </form>
        <div class="nexo-powered">Atención en línea · Nexo</div>
      </section>
      <button class="nexo-fab" aria-label="Abrir chat">✣</button>`;

    document.body.appendChild(host);

    const panel = shadow.querySelector('.nexo-panel');
    const fab = shadow.querySelector('.nexo-fab');
    const close = shadow.querySelector('.nexo-close');
    const proactiveEl = shadow.querySelector('.nexo-proactive');
    const proactiveClose = shadow.querySelector('.nexo-proactive-close');
    const statusText = shadow.querySelector('.nexo-status-text');
    const messages = shadow.querySelector('.nexo-messages');
    const suggestionsBox = shadow.querySelector('.nexo-suggestions');
    const csatBar = shadow.querySelector('.nexo-csat');
    const form = shadow.querySelector('.nexo-form');
    const input = shadow.querySelector('.nexo-input');
    const send = shadow.querySelector('.nexo-send');
    const humanTrigger = shadow.querySelector('.nexo-human-trigger');
    const leadTrigger = shadow.querySelector('.nexo-lead-trigger');
    const leadForm = shadow.querySelector('.nexo-lead-form');

    let cursor = 0;
    let pollTimer = null;
    let hasConversation = hadPreviousChat;
    let historyLoaded = false;
    let botPaused = false;
    let rated = false;

    function dismissProactive() {
      if (proactiveEl) proactiveEl.remove();
      try { sessionStorage.setItem(proactiveKey, '1'); } catch {}
    }

    function markConversationActive() {
      hasConversation = true;
      try { sessionStorage.setItem(activeKey, '1'); } catch {}
    }

    function updateStatus() {
      statusText.textContent = botPaused
        ? `${config.businessName} · Equipo humano`
        : `${config.businessName} · En línea`;
      if (botPaused) humanTrigger.disabled = true;
    }

    async function loadExistingHistory() {
      if (historyLoaded || !hadPreviousChat) return;
      historyLoaded = true;
      try {
        const response = await fetch(`${baseUrl}/api/public/${encodeURIComponent(businessId)}/conversations/${encodeURIComponent(visitorId)}/messages?all=1`);
        if (!response.ok) {
          hasConversation = false;
          try { sessionStorage.removeItem(activeKey); } catch {}
          return;
        }
        const data = await safeJson(response);
        const list = Array.isArray(data.messages) ? data.messages : [];
        if (list.length) {
          if (suggestionsBox) suggestionsBox.remove();
          for (const m of list) {
            if (m.from === 'visitor') addMessage(m.text, 'user');
            else if (m.from === 'human') addMessage(m.text, 'human', 'Equipo');
            else addMessage(m.text, 'assistant');
          }
          cursor = data.cursor || list.length;
          botPaused = Boolean(data.botPaused);
          rated = Boolean(data.rating);
          updateStatus();
          if (!rated && list.length >= 2) csatBar.classList.add('open');
          startPolling();
        }
      } catch {}
    }

    function openChat() {
      dismissProactive();
      panel.classList.add('open');
      fab.hidden = true;
      input.focus();
      if (hadPreviousChat && !historyLoaded) loadExistingHistory();
      else if (hasConversation) startPolling();
    }

    fab.addEventListener('click', openChat);
    if (proactiveEl) {
      proactiveEl.addEventListener('click', e => {
        if (e.target === proactiveClose) { dismissProactive(); return; }
        openChat();
      });
    }
    close.addEventListener('click', () => {
      panel.classList.remove('open');
      fab.hidden = false;
      fab.focus();
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    });

    if (suggestionsBox) {
      suggestionsBox.addEventListener('click', e => {
        const chip = e.target.closest('.nexo-chip');
        if (!chip) return;
        const text = chip.dataset.text || '';
        if (text) sendMessage(text);
      });
    }

    leadTrigger.addEventListener('click', () => {
      leadForm.classList.toggle('open');
      if (leadForm.classList.contains('open')) leadForm.elements.name.focus();
    });

    humanTrigger.addEventListener('click', async () => {
      humanTrigger.disabled = true;
      if (suggestionsBox) suggestionsBox.remove();
      try {
        const response = await fetch(`${baseUrl}/api/public/${encodeURIComponent(businessId)}/handoff`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ visitorId })
        });
        const data = await safeJson(response);
        if (!response.ok) throw new Error(data.error || 'No pudimos derivar tu consulta.');
        cursor = data.cursor || cursor;
        botPaused = true;
        markConversationActive();
        updateStatus();
        addMessage(data.answer, 'system');
        startPolling();
      } catch (error) {
        humanTrigger.disabled = false;
        addMessage(error.message || 'No pudimos conectar con el equipo.', 'error');
      }
    });

    csatBar.addEventListener('click', async e => {
      const btn = e.target.closest('.nexo-star');
      if (!btn || rated || !hasConversation) return;
      const rating = Number(btn.dataset.rate);
      if (!rating) return;
      rated = true;
      shadow.querySelectorAll('.nexo-star').forEach(s => s.classList.toggle('active', Number(s.dataset.rate) <= rating));
      try {
        await fetch(`${baseUrl}/api/public/${encodeURIComponent(businessId)}/feedback`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ visitorId, rating })
        });
        csatBar.innerHTML = `<span>¡Gracias por calificar con ${rating}/5 ★!</span>`;
        setTimeout(() => csatBar.classList.remove('open'), 2500);
      } catch {
        rated = false;
      }
    });

    leadForm.addEventListener('submit', async event => {
      event.preventDefault();
      const fd = new FormData(leadForm);
      const button = leadForm.querySelector('button');
      button.disabled = true;
      try {
        const response = await fetch(`${baseUrl}/api/public/${encodeURIComponent(businessId)}/leads`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: fd.get('name'), phone: fd.get('phone'), email: fd.get('email'), need: fd.get('need') })
        });
        const data = await safeJson(response);
        if (!response.ok) throw new Error(data.error || 'No pudimos registrar tus datos.');
        leadForm.reset();
        leadForm.classList.remove('open');
        addMessage('Gracias. Enviamos tus datos al equipo del negocio para que pueda contactarte.', 'system');
      } catch (error) {
        addMessage(error.message || 'No pudimos registrar tus datos. Intentá de nuevo.', 'error');
      } finally {
        button.disabled = false;
      }
    });

    function extractHostPageContext() {
      if (config.readHostPage === false) return null;
      try {
        const rootEl = document.querySelector('main, article, [role="main"]') || document.body;
        if (!rootEl) return null;
        const skipTags = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'IFRAME', 'FORM', 'INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'BUTTON', 'NAV']);
        const parts = [];
        let total = 0;
        const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, {
          acceptNode(node) {
            let el = node.parentElement;
            while (el) {
              if (el.id === 'nexo-assistant-widget' || skipTags.has(el.tagName)) return NodeFilter.FILTER_REJECT;
              if (el.hidden || el.getAttribute?.('aria-hidden') === 'true') return NodeFilter.FILTER_REJECT;
              el = el.parentElement;
            }
            return node.nodeValue && node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
          }
        });
        while (walker.nextNode() && total < 2400) {
          const chunk = walker.currentNode.nodeValue.replace(/\s+/g, ' ').trim();
          if (chunk.length < 2) continue;
          parts.push(chunk);
          total += chunk.length + 1;
        }
        const text = parts.join(' ').slice(0, 2400).trim();
        if (!text) return null;
        return {
          url: `${location.origin}${location.pathname}`,
          title: String(document.title || '').slice(0, 180),
          text
        };
      } catch {
        return null;
      }
    }

    async function sendMessage(raw) {
      const message = String(raw || '').trim();
      if (!message || send.disabled) return;
      if (suggestionsBox) suggestionsBox.remove();
      addMessage(message, 'user');
      input.value = '';
      send.disabled = true;
      const typing = document.createElement('div');
      typing.className = 'nexo-typing';
      typing.textContent = botPaused ? 'Enviando al equipo…' : `${config.assistantName} está escribiendo…`;
      messages.appendChild(typing);
      messages.scrollTop = messages.scrollHeight;
      try {
        const pageContext = extractHostPageContext();
        const response = await fetch(`${baseUrl}/api/public/${encodeURIComponent(businessId)}/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message, visitorId, pageContext })
        });
        const data = await safeJson(response);
        typing.remove();
        if (!response.ok) throw new Error(data.error || 'No pudimos enviar tu consulta.');
        cursor = data.cursor || cursor;
        botPaused = Boolean(data.botPaused);
        markConversationActive();
        updateStatus();
        if (data.answer) {
          addMessage(data.answer, data.handoff ? 'system' : 'assistant');
        } else if (data.botPaused) {
          addMessage('Tu mensaje llegó al equipo humano. Te responderán por acá.', 'system');
        }
        if (!rated) csatBar.classList.add('open');
        startPolling();
      } catch (error) {
        typing.remove();
        addMessage(error.message || 'No pudimos conectar. Intentá de nuevo en un momento.', 'error');
      } finally {
        send.disabled = false;
        input.focus();
      }
    }

    form.addEventListener('submit', event => {
      event.preventDefault();
      sendMessage(input.value);
    });

    function startPolling() {
      if (pollTimer || !hasConversation || !panel.classList.contains('open')) return;
      pollTimer = setInterval(async () => {
        if (!panel.classList.contains('open')) return;
        try {
          const response = await fetch(`${baseUrl}/api/public/${encodeURIComponent(businessId)}/conversations/${encodeURIComponent(visitorId)}/messages?after=${cursor}`);
          if (!response.ok) return;
          const data = await safeJson(response);
          cursor = data.cursor || cursor;
          if (typeof data.botPaused === 'boolean' && data.botPaused !== botPaused) {
            botPaused = data.botPaused;
            updateStatus();
          }
          for (const msg of data.messages || []) {
            addMessage(msg.text, 'human', 'Equipo');
          }
        } catch {}
      }, 5000);
    }

    async function safeJson(response) {
      try { return await response.json(); }
      catch { return {}; }
    }

    function addMessage(text, type, tag = '') {
      const item = document.createElement('div');
      item.className = `nexo-msg ${type}`;
      item.textContent = text;
      if (tag) {
        const meta = document.createElement('span');
        meta.className = 'nexo-msg-tag';
        meta.textContent = tag;
        item.appendChild(meta);
      }
      messages.appendChild(item);
      messages.scrollTop = messages.scrollHeight;
    }
  }

  function escapeHtml(value) {
    return String(value || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function escapeAttr(value) {
    return escapeHtml(value).replace(/`/g, '&#96;');
  }
})();
