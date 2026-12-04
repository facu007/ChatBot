(() => {
  let state = null;
  let currentUser = null;
  let apiAiConfigured = false;
  let authMode = 'login';
  let saveChain = Promise.resolve();
  let toastTimer;
  let onboardingStep = 1;
  let leadFromChat = false;
  let searchTerm = '';
  let sendingSandbox = false;
  const root = document.querySelector('#view');
  const modalRoot = document.querySelector('#modal-root');
  const viewNames = { overview: 'Resumen', inbox: 'Bandeja', leads: 'Clientes potenciales', knowledge: 'Base de conocimiento', services: 'Servicios y precios', assistant: 'Tu asistente', integrations: 'Integraciones', billing: 'Plan y uso' };

  function apiRequest(url, options = {}) {
    return fetch(url, { credentials: 'same-origin', ...options, headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) } }).then(async response => {
      let data = {}; try { data = await response.json(); } catch {}
      if (!response.ok) throw new Error(data.error || 'No se pudo completar la solicitud.');
      return data;
    });
  }
  function workspacePayload() {
    return { business: state.business, services: state.services, faqs: state.faqs, leads: state.leads, conversations: state.conversations, sandboxMessages: state.sandboxMessages, selectedConversation: state.selectedConversation, currentView: state.currentView, onboardingComplete: state.onboardingComplete };
  }
  function save() {
    if (!state || !currentUser) return Promise.resolve();
    updateBusinessLabels();
    const payload = JSON.stringify(workspacePayload());
    saveChain = saveChain.catch(() => {}).then(() => apiRequest('/api/workspace', { method: 'PUT', body: payload })).then(data => {
      if (!data?.workspace || !state) return;
      const localLeadIds = new Set(state.leads.map(l => l.id));
      const newWidgetLeads = (data.workspace.leads || []).filter(l => l.source === 'Widget web' && !localLeadIds.has(l.id));
      if (newWidgetLeads.length) state.leads = [...newWidgetLeads, ...state.leads];
      const localConvIds = new Set(state.conversations.map(c => c.id));
      const newWidgetConvs = (data.workspace.conversations || []).filter(c => c.channel === 'Widget web' && !localConvIds.has(c.id));
      if (newWidgetConvs.length) state.conversations = [...newWidgetConvs, ...state.conversations];
      updateBusinessLabels();
    }).catch(error => showToast(error.message || 'No se pudo guardar el espacio.'));
    return saveChain;
  }
  function escapeHtml(value = '') {
    return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  }
  function money(amount) { return '$' + Number(amount || 0).toLocaleString('es-AR'); }
  function safeColor(value) { return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? value : '#5968dc'; }
  function dateLabel(value) {
    const d = new Date(value); const diff = Date.now() - d.getTime();
    if (diff < 3600000) return `hace ${Math.max(1, Math.floor(diff / 60000))} min`;
    if (diff < 86400000) return `hace ${Math.floor(diff / 3600000)} h`;
    return d.toLocaleDateString('es-AR', { day: '2-digit', month: 'short' });
  }
  function initials(name) { return String(name || '?').trim().split(/\s+/).slice(0, 2).map(p => p[0]).join('').toUpperCase(); }
  function updateBusinessLabels() {
    if (!state) return;
    document.querySelector('#sidebar-business').textContent = state.business.name;
    document.querySelector('.workspace-avatar').textContent = initials(state.business.name);
    document.querySelector('.breadcrumbs span').textContent = state.business.name;
    document.querySelector('#inbox-count').textContent = state.conversations.filter(c => c.status !== 'Resuelta').length;
    if (currentUser) {
      document.querySelector('.profile-copy strong').textContent = currentUser.name;
      document.querySelector('.profile-copy small').textContent = currentUser.email;
      document.querySelector('.profile-avatar').textContent = initials(currentUser.name).slice(0, 1);
      document.querySelector('.top-avatar').textContent = initials(currentUser.name).slice(0, 1);
    }
  }
  function showToast(message) {
    const el = document.querySelector('#toast'); el.textContent = message; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2700);
  }
  function setView(view, nextSearch = '') {
    if (!viewNames[view]) return;
    state.currentView = view; searchTerm = nextSearch;
    document.querySelector('#global-search').value = nextSearch;
    document.querySelector('#top-title').textContent = viewNames[view];
    document.querySelectorAll('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.view === view));
    render(); save();
  }
  function pageHead(title, description, action = '') {
    return `<div class="page-head"><div><div class="eyebrow">${escapeHtml(state.business.name)} <span style="color:#a0a8b5;font-weight:500;letter-spacing:0;text-transform:none">· espacio privado</span></div><h1>${title}</h1><p>${description}</p></div>${action ? `<div class="page-actions">${action}</div>` : ''}</div>`;
  }
  function actionButton(text, action, primary = false, extra = '') {
    return `<button class="btn ${primary ? 'btn-primary' : ''}" data-action="${action}" ${extra}>${text}</button>`;
  }
  function render() {
    updateBusinessLabels();
    const views = { overview: renderOverview, inbox: renderInbox, leads: renderLeads, knowledge: renderKnowledge, services: renderServices, assistant: renderAssistant, integrations: renderIntegrations, billing: renderBilling };
    root.innerHTML = (views[state.currentView] || renderOverview)();
  }
  function renderAuth(error = '') {
    const authRoot = document.querySelector('#auth-screen');
    document.querySelector('#app-shell').hidden = true;
    authRoot.hidden = false;
    const registering = authMode === 'register';
    authRoot.innerHTML = `<div class="auth-story"><div class="auth-brand"><span class="brand-mark">n</span>nexo</div><div class="auth-story-copy"><div class="eyebrow">ATENCIÓN CONECTADA</div><h1>Tu negocio, siempre cerca de tus clientes.</h1><p>Centralizá consultas, respuestas y contactos en un espacio sencillo para tu equipo.</p><div class="auth-benefits"><div class="auth-benefit"><span class="auth-check">✓</span>Información y precios en un solo lugar</div><div class="auth-benefit"><span class="auth-check">✓</span>Widget web para recibir consultas</div><div class="auth-benefit"><span class="auth-check">✓</span>Contactos y conversaciones por negocio</div><div class="auth-benefit"><span class="auth-check">✓</span>Datos de cada negocio organizados en un solo lugar</div></div></div><div class="auth-story-foot">Nexo · Las conversaciones de tu negocio, en orden.</div></div><div class="auth-form-side"><section class="auth-card"><h2>${registering ? 'Creá tu espacio' : 'Qué bueno verte'}</h2><p>${registering ? 'Registrá tu cuenta y empezá a configurar el asistente.' : 'Iniciá sesión para entrar al espacio de tu negocio.'}</p>${error ? `<div class="auth-error">${escapeHtml(error)}</div>` : ''}<form class="auth-form" id="auth-form">${registering ? `${field('Tu nombre','name','','text','Nombre y apellido')}${field('Nombre del negocio','businessName','','text','Por ejemplo, Estudio Norte')}` : ''}${field('Correo electrónico','email','','email','nombre@correo.com')}${field('Contraseña','password','','password',registering?'10 caracteres como mínimo':'Tu contraseña')}${registering ? '<div class="field-hint">La contraseña debe tener al menos 10 caracteres.</div>' : ''}<button class="btn btn-primary auth-submit" type="submit">${registering ? 'Crear cuenta y espacio' : 'Iniciar sesión'} <span>→</span></button></form><div class="auth-switch">${registering ? '¿Ya tenés cuenta?' : '¿Todavía no tenés cuenta?'} <button data-action="auth-toggle">${registering ? 'Iniciá sesión' : 'Crear un espacio'}</button></div><div class="auth-local-note">Cada cuenta tiene un espacio privado para organizar la atención de su negocio.</div></section></div>`;
  }
  async function enterApp(user, showSetup = false) {
    currentUser = user;
    const response = await apiRequest('/api/workspace');
    state = response.workspace;
    if (!viewNames[state.currentView]) state.currentView = 'overview';
    document.querySelector('#auth-screen').hidden = true;
    document.querySelector('#app-shell').hidden = false;
    document.querySelector('#top-title').textContent = viewNames[state.currentView];
    document.querySelectorAll('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.view === state.currentView));
    render();
    if (showSetup) setTimeout(openOnboarding, 120);
  }
  async function initialize() {
    if (location.protocol === 'file:') {
      const authRoot = document.querySelector('#auth-screen');
      document.querySelector('#app-shell').hidden = true;
      authRoot.hidden = false;
      authRoot.innerHTML = `<div class="auth-story"><div class="auth-brand"><span class="brand-mark">n</span>nexo</div><div class="auth-story-copy"><div class="eyebrow">INICIAR NEXO</div><h1>Abrí el panel desde el servidor.</h1><p>El archivo abierto directamente no puede comunicarse con la API. El servidor local ya entrega tanto el panel como los datos del negocio.</p><div class="auth-benefits"><a class="btn btn-primary" style="width:max-content;padding:12px 16px" href="http://127.0.0.1:3000">Abrir Nexo →</a><div class="auth-benefit"><span class="auth-check">1</span>Si el enlace no carga, abrí una terminal en la carpeta del proyecto.</div><div class="auth-benefit"><span class="auth-check">2</span>Ejecutá <code>npm start</code> y volvé a abrir el enlace.</div></div></div><div class="auth-story-foot">No abras index.html directamente.</div></div><div class="auth-form-side"><section class="auth-card"><h2>Usá la dirección local</h2><p>Copiá esta dirección en la barra del navegador para iniciar sesión y configurar el negocio.</p><div class="widget-code">http://127.0.0.1:3000</div><div class="auth-local-note">La página y la API deben usar el mismo origen HTTP para que el inicio de sesión, el guardado y el widget funcionen.</div></section></div>`;
      return;
    }
    try {
      const session = await apiRequest('/api/auth/session');
      apiAiConfigured = session.aiConfigured;
      if (session.authenticated) { await enterApp(session.user); return; }
      renderAuth();
    } catch (error) { renderAuth('No se puede conectar con el servidor. Iniciá la app con npm start y volvé a cargar esta página.'); }
  }
  async function submitAuth(form) {
    const fd = new FormData(form); const registering = authMode === 'register';
    const body = { email: String(fd.get('email') || '').trim(), password: String(fd.get('password') || '') };
    if (registering) { body.name = String(fd.get('name') || '').trim(); body.businessName = String(fd.get('businessName') || '').trim(); }
    const button = form.querySelector('[type=submit]'); button.disabled = true; button.textContent = registering ? 'Creando espacio…' : 'Ingresando…';
    try {
      const session = await apiRequest(registering ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body: JSON.stringify(body) });
      apiAiConfigured = session.aiConfigured; await enterApp(session.user, registering);
    } catch (error) { renderAuth(error.message); }
  }
  async function logout() {
    try { await apiRequest('/api/auth/logout', { method: 'POST', body: '{}' }); } catch {}
    state = null; currentUser = null; closeModal(); authMode = 'login'; renderAuth();
  }

  function renderOverview() {
    const active = state.conversations.filter(c => c.status !== 'Resuelta').length;
    const newLeads = state.leads.filter(l => l.status === 'Nuevo').length;
    const recent = [...state.conversations].sort((a, b) => new Date(b.time) - new Date(a.time)).slice(0, 4);
    const weekCounts = Array.from({ length: 7 }, (_, idx) => {
      const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0); dayStart.setDate(dayStart.getDate() - (6 - idx));
      const dayEnd = new Date(dayStart); dayEnd.setDate(dayEnd.getDate() + 1);
      return state.conversations.filter(c => new Date(c.time) >= dayStart && new Date(c.time) < dayEnd).length;
    });
    const max = Math.max(2, ...weekCounts);
    const bars = weekCounts.map((count, index) => `<div class="bar-group"><div class="bar ${index === 6 ? 'active' : ''}" style="height:${Math.max(4, count / max * 100)}%" title="${count} conversaciones"></div><div class="bar secondary" style="height:${Math.max(3, state.leads.filter(l => {const d=new Date(l.createdAt);return d.toDateString()===new Date(Date.now()-(6-index)*86400000).toDateString()}).length / max * 60)}%" title="Clientes potenciales"></div></div>`).join('');
    return `${pageHead(`Hola, ${escapeHtml(currentUser.name.split(/\s+/)[0])} 👋`, 'Este es el pulso de la atención de tu negocio.', `${actionButton('Probar asistente', 'go-assistant', true)}${actionButton('Ajustar negocio', 'business-settings')}`)}
      <div class="notice" style="margin-bottom:15px;background:#eef7f3;color:#34745f"><strong>Espacio privado activo</strong>Los cambios se guardan en el servidor de esta instalación y solo son visibles para esta cuenta.</div>
      <div class="grid stats-grid">
        <div class="stat-card"><div class="stat-head">Conversaciones activas <span class="stat-icon">▤</span></div><div class="stat-value">${active}</div><div class="stat-foot">En la bandeja del negocio</div></div>
        <div class="stat-card"><div class="stat-head">Clientes potenciales <span class="stat-icon">♙</span></div><div class="stat-value">${state.leads.length}</div><div class="stat-foot">${newLeads} nuevos para contactar</div></div>
        <div class="stat-card"><div class="stat-head">Respuestas cargadas <span class="stat-icon">▧</span></div><div class="stat-value">${state.faqs.length}</div><div class="stat-foot">En tu base de conocimiento</div></div>
        <div class="stat-card"><div class="stat-head">Servicios publicados <span class="stat-icon">✳</span></div><div class="stat-value">${state.services.filter(s => s.active).length}</div><div class="stat-foot">Disponibles para consultar</div></div>
      </div>
      <div class="grid overview-grid">
        <section class="panel"><div class="panel-head"><div><h2 class="panel-title">Actividad reciente</h2><div class="panel-subtitle">Conversaciones registradas en tu servidor</div></div><div class="chart-legend"><span><i class="legend-dot"></i>Conversaciones</span><span><i class="legend-dot light"></i>Clientes</span></div></div>
          <div class="chart-wrap"><div class="chart-grid"><span></span><span></span><span></span><span></span></div><div class="chart-bars">${bars}</div></div><div class="chart-days">${Array.from({length:7},(_,i)=>{const d=new Date();d.setDate(d.getDate()-(6-i));return `<span>${d.toLocaleDateString('es-AR',{weekday:'short'}).replace('.','')}</span>`}).join('')}</div>
        </section>
        <section class="panel"><div class="panel-head"><div><h2 class="panel-title">Últimas conversaciones</h2><div class="panel-subtitle">Lo que está pasando en tu bandeja</div></div><button class="text-link" data-view="inbox">Ver bandeja →</button></div>
          <div class="activity-list">${recent.length ? recent.map((c,i)=>`<div class="activity-item"><div class="person-avatar ${i%3===1?'peach':i%3===2?'green':''}">${escapeHtml(c.initials || initials(c.name))}</div><div class="activity-copy"><strong>${escapeHtml(c.name)}</strong><span>${escapeHtml(c.topic || c.messages.at(-1)?.text || 'Conversación')}</span></div><span class="activity-time">${dateLabel(c.time)}</span></div>`).join('') : emptyState('Todavía no hay conversaciones','Probá el asistente o compartí el widget para recibir consultas.')}</div>
        </section>
      </div>
      <div class="grid lower-grid">
        <section class="panel"><div class="panel-head"><div><h2 class="panel-title">Tu asistente</h2><div class="panel-subtitle">Respuestas respaldadas por la información de tu negocio</div></div><span class="status-pill ${apiAiConfigured?'status-green':'status-amber'}">${state.business.enabled?(apiAiConfigured?'IA conectada':'Modo conocimiento'):'Desactivado'}</span></div>
          <div class="assistant-status"><div class="assistant-orb">✣</div><div class="assistant-status-copy"><strong>${escapeHtml(state.business.assistantName)} está ${state.business.enabled?'habilitado':'pausado'}</strong><span>${apiAiConfigured?'La API de IA está configurada en este servidor.':'Sin clave de IA, responde con tus preguntas, servicios y datos confirmados.'}</span></div></div>
          <div class="setup-progress"><div class="progress-copy"><span>Configuración del espacio</span><strong>${setupProgress()}%</strong></div><div class="progress-track"><div class="progress-fill" style="width:${setupProgress()}%"></div></div><div class="setup-foot"><span>${state.faqs.length} respuestas · ${state.services.length} servicios</span><button data-action="onboarding">Continuar configuración →</button></div></div>
        </section>
        <section class="panel"><div class="panel-head"><div><h2 class="panel-title">Conectá tus herramientas</h2><div class="panel-subtitle">Integraciones disponibles para preparar</div></div><button class="text-link" data-view="integrations">Ver todas</button></div>
          ${[['◉','WhatsApp','Atención por mensajería'],['▦','Google Calendar','Agenda y reservas'],['✳','IA conversacional','Respuestas con modelo de lenguaje']].map(x=>`<div class="connect-row"><div class="connect-icon">${x[0]}</div><div class="connect-copy"><strong>${x[1]}</strong><small>${x[2]}</small></div><span class="status-pill status-muted">Pendiente</span></div>`).join('')}
        </section>
      </div>`;
  }
  function setupProgress() {
    let points = 20;
    if (state.business.about) points += 20;
    if (state.business.hours && state.business.address) points += 20;
    if (state.services.length) points += 20;
    if (state.faqs.length) points += 10;
    if (state.business.assistantName) points += 10;
    return state.onboardingComplete ? 100 : Math.min(points, 80);
  }
  function emptyState(title, text) { return `<div class="empty-state"><strong>${escapeHtml(title)}</strong><p>${escapeHtml(text)}</p></div>`; }

  function renderInbox() {
    const conversation = state.conversations.find(c => c.id === state.selectedConversation) || state.conversations[0];
    const list = state.conversations.filter(c => `${c.name} ${c.topic} ${c.status} ${c.messages.map(m => m.text).join(' ')}`.toLowerCase().includes(searchTerm.toLowerCase()));
    const agentFirstName = escapeHtml(currentUser?.name?.split(/\s+/)[0] || 'Equipo');
    const chat = conversation ? `<div class="conversation-layout"><div class="conversation-list"><div class="conversation-list-head"><strong>Conversaciones</strong><p>${state.conversations.length} conversaciones del negocio</p><label class="toolbar-search"><span>⌕</span><input id="inbox-search" value="${escapeHtml(searchTerm)}" placeholder="Buscar conversación" /></label></div>${list.length ? list.map(c=>`<div class="conversation-row ${c.id===conversation.id?'selected':''}" data-action="select-conversation" data-id="${escapeHtml(c.id)}"><div class="conversation-row-top"><div class="person-avatar">${escapeHtml(c.initials||initials(c.name))}</div><strong>${escapeHtml(c.name)}</strong><time>${dateLabel(c.time)}</time></div><p>${escapeHtml(c.messages.at(-1)?.text || c.topic || '')}</p></div>`).join('') : emptyState('No encontramos resultados','Probá con otro nombre o consulta.')}</div>
      <div class="conversation-thread"><div class="thread-head"><div class="person-avatar">${escapeHtml(conversation.initials||initials(conversation.name))}</div><div class="thread-head-copy"><strong>${escapeHtml(conversation.name)}</strong><small>${escapeHtml(conversation.channel || 'Web')} · ${escapeHtml(conversation.status)}</small></div><div class="thread-actions"><button class="btn btn-sm" data-action="mark-resolved" data-id="${escapeHtml(conversation.id)}">${conversation.status==='Resuelta'?'Reabrir':'✓ Resolver'}</button><button class="btn btn-sm" data-action="create-lead-from-thread" data-id="${escapeHtml(conversation.id)}">♙ Lead</button></div></div>
        <div class="thread-body"><div class="thread-date">${new Date(conversation.time).toLocaleDateString('es-AR',{day:'numeric',month:'long'})}</div>${conversation.messages.map(m=>`<div class="message ${m.from==='human'?'outgoing':''}"><div class="message-bubble">${escapeHtml(m.text)}</div><time>${new Date(m.time).toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit'})}${m.from==='human'?` · ${agentFirstName}`:''}</time></div>`).join('')}</div>
        <form class="thread-composer" id="reply-form" data-id="${escapeHtml(conversation.id)}"><input name="reply" required placeholder="Responder como persona…" autocomplete="off" /><button class="btn btn-primary btn-sm" type="submit">Enviar ↗</button></form></div>
      <aside class="thread-context"><div class="context-title">Contexto</div><div class="context-block"><strong>${escapeHtml(conversation.name)}</strong><span>${escapeHtml(conversation.channel || 'Canal web')}<br>Último mensaje ${dateLabel(conversation.time)}</span></div><div class="context-block"><strong>Motivo probable</strong><span>${escapeHtml(conversation.topic || 'Consulta general')}</span></div><div class="context-block"><strong>Datos del cliente</strong><span>Usá «♙ Lead» para registrar datos de contacto en Clientes potenciales.</span></div><div class="context-block"><strong>Estado</strong><span>${escapeHtml(conversation.status)}</span></div></aside></div>` : emptyState('Sin conversaciones','Probá el asistente para generar una conversación de muestra.');
    return `${pageHead('Bandeja de entrada', 'Revisá las consultas y seguí cada conversación.', actionButton('Probar asistente', 'go-assistant', true))}${chat}`;
  }

  function renderLeads() {
    const rows = state.leads.filter(l=>`${l.name} ${l.need} ${l.phone} ${l.email}`.toLowerCase().includes(searchTerm.toLowerCase()));
    const table = rows.length ? `<div class="table-wrap"><table><thead><tr><th>Contacto</th><th>Necesidad</th><th>Origen</th><th>Fecha</th><th>Estado</th><th></th></tr></thead><tbody>${rows.map(l=>`<tr><td><div class="td-person"><div class="person-avatar">${escapeHtml(initials(l.name))}</div><div><strong>${escapeHtml(l.name)}</strong><div style="font-size:8px;color:#9aa3b0;margin-top:3px">${escapeHtml(l.email || l.phone || 'Sin contacto')}</div></div></div></td><td>${escapeHtml(l.need)}</td><td>${escapeHtml(l.source)}</td><td>${dateLabel(l.createdAt)}</td><td><select class="filter-select lead-status" data-id="${escapeHtml(l.id)}" aria-label="Estado de ${escapeHtml(l.name)}">${['Nuevo','Contactado','Calificado','Cerrado'].map(s=>`<option ${s===l.status?'selected':''}>${s}</option>`).join('')}</select></td><td><button class="row-action" data-action="lead-details" data-id="${escapeHtml(l.id)}" aria-label="Ver datos">···</button></td></tr>`).join('')}</tbody></table></div>` : emptyState('Todavía no hay clientes potenciales','Los contactos del widget y los que agregue tu equipo aparecerán acá.');
    return `${pageHead('Clientes potenciales', 'Personas interesadas en tus servicios, listas para continuar la conversación.', actionButton('+ Agregar contacto', 'new-lead', true))}
      <div class="grid stats-grid"><div class="stat-card"><div class="stat-head">Total de contactos <span class="stat-icon">♙</span></div><div class="stat-value">${state.leads.length}</div><div class="stat-foot">Guardados en el servidor</div></div><div class="stat-card"><div class="stat-head">Nuevos <span class="stat-icon">✳</span></div><div class="stat-value">${state.leads.filter(l=>l.status==='Nuevo').length}</div><div class="stat-foot">Pendientes de contactar</div></div><div class="stat-card"><div class="stat-head">Contactados <span class="stat-icon">↗</span></div><div class="stat-value">${state.leads.filter(l=>l.status==='Contactado').length}</div><div class="stat-foot">Estado actualizado por tu equipo</div></div><div class="stat-card"><div class="stat-head">Con email <span class="stat-icon">✉</span></div><div class="stat-value">${state.leads.filter(l=>l.email).length}</div><div class="stat-foot">Contactos con correo cargado</div></div></div>
      <section class="panel table-panel"><div class="table-toolbar"><h2>Todos los contactos</h2><label class="toolbar-search"><span>⌕</span><input class="section-search" placeholder="Buscar persona" value="${escapeHtml(searchTerm)}" /></label></div>${table}</section>`;
  }

  function renderKnowledge() {
    const filtered = state.faqs.filter(f=>`${f.question} ${f.answer} ${f.category}`.toLowerCase().includes(searchTerm.toLowerCase()));
    return `${pageHead('Base de conocimiento', 'Escribí respuestas confirmadas para que tu asistente pueda orientar mejor.', `${actionButton('＋ Agregar respuesta', 'new-faq', true)}`)}
      <div class="content-layout"><section class="faq-list">${filtered.length?filtered.map(f=>`<article class="faq-card"><div class="faq-card-top"><strong>${escapeHtml(f.question)}</strong><button class="row-action" data-action="edit-faq" data-id="${escapeHtml(f.id)}" aria-label="Editar respuesta">✎</button><button class="row-action" data-action="delete-faq" data-id="${escapeHtml(f.id)}" aria-label="Eliminar respuesta">×</button></div><p>${escapeHtml(f.answer)}</p><div class="faq-meta">${escapeHtml(f.category||'General')} · Respuesta disponible para el asistente y el widget</div></article>`).join(''):emptyState('No hay respuestas con ese término','Agregá información confirmada del negocio.')}</section>
      <aside><div class="side-note"><strong>Respuestas confiables</strong><p>Sin API de IA, el asistente busca coincidencias en estas respuestas, los precios y los datos del negocio. Si no encuentra una respuesta, avisa que falta información.</p></div><div class="side-note"><strong>Una buena pregunta frecuente</strong><p>Escribí una pregunta como la haría un cliente. Respondé con datos concretos y evitá prometer disponibilidad que no esté confirmada.</p></div><div class="side-note" style="background:#fff5e6"><strong>Alcance de esta versión</strong><p>Sin una clave de IA, la respuesta usa coincidencias de palabras dentro del contenido de este negocio.</p></div></aside></div>`;
  }

  function renderServices() {
    const list = state.services.filter(s=>`${s.name} ${s.description}`.toLowerCase().includes(searchTerm.toLowerCase()));
    return `${pageHead('Servicios y precios', 'Mantené la oferta y los valores que el asistente puede comunicar.', actionButton('＋ Agregar servicio', 'new-service', true))}
      <div class="panel" style="margin-bottom:15px"><div class="panel-head" style="margin:0"><div><h2 class="panel-title">${list.length} servicios</h2><div class="panel-subtitle">Precios en pesos argentinos · editables por vos</div></div><label class="toolbar-search"><span>⌕</span><input class="section-search" value="${escapeHtml(searchTerm)}" placeholder="Buscar servicio" /></label></div></div>
      <div class="service-list">${list.length?list.map((s,i)=>`<article class="service-card"><div class="service-thumb">${['✂','✳','❋','◈'][i%4]}</div><div class="service-copy"><strong>${escapeHtml(s.name)}</strong><p>${escapeHtml(s.description)}</p></div><div class="service-price">${money(s.price)}<small>${Number(s.duration)||0} min</small></div><span class="status-pill ${s.active?'status-green':'status-muted'}">${s.active?'Visible':'Oculto'}</span><button class="row-action" data-action="edit-service" data-id="${escapeHtml(s.id)}" aria-label="Editar servicio">✎</button></article>`).join(''):emptyState('No hay servicios con ese término','Agregá servicios y precios confirmados.')}</div>
      <p class="field-hint" style="margin-top:14px">Los cambios se guardan en el servidor y el widget consulta estos precios al responder.</p>`;
  }

  function renderAssistant() {
    const msgs = state.sandboxMessages;
    return `${pageHead('Probá tu asistente', 'Conversá para ver qué puede responder a partir de la información cargada.', `<span class="status-pill ${apiAiConfigured?'status-green':'status-amber'}">${apiAiConfigured?'API de IA configurada':'Modo conocimiento'}</span>`)}
      <div class="content-layout"><div><div class="chat-preview" style="--assistant-color:${safeColor(state.business.color)}"><div class="chat-preview-head"><div class="assistant-orb">✣</div><div><strong>${escapeHtml(state.business.assistantName)}</strong><small>${escapeHtml(state.business.name)} · prueba de configuración</small></div></div>
        <div class="chat-messages" id="sandbox-messages"><p class="chat-note">${escapeHtml(state.business.greeting)}</p>${msgs.map(m=>`<div class="chat-bubble ${m.from==='user'?'user':''}">${escapeHtml(m.text)}${m.from==='assistant'?`<small style="display:block;opacity:.7;margin-top:5px;font-size:8px">${m.mode==='ia'?'Respuesta con IA':'Respuesta con conocimiento del negocio'}</small>`:''}</div>`).join('')}</div>
        <form id="chat-form" class="chat-input-row"><input name="message" placeholder="Escribí una consulta…" autocomplete="off" required /><button class="btn btn-primary btn-sm" type="submit" aria-label="Enviar consulta">Enviar ↗</button></form></div>
        <div class="suggestion-chips">${['¿Cuánto cuesta el corte?','¿Qué horarios tienen?','¿Dónde queda el local?','¿Puedo reservar?'].map(q=>`<button class="suggestion-chip" data-action="suggestion" data-text="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('')}</div>
      </div><aside><section class="panel form-panel" style="padding:14px;margin-bottom:12px"><div class="panel-head"><div><h2 class="panel-title">Personalidad y apariencia</h2><div class="panel-subtitle">Ajustes guardados en el servidor</div></div></div><form id="assistant-settings-form"><div class="field"><label for="assistant-name">Nombre del asistente</label><input id="assistant-name" name="assistantName" value="${escapeHtml(state.business.assistantName)}" required /></div><div class="field"><label for="assistant-personality">Personalidad</label><select id="assistant-personality" name="personality">${['Cálida y profesional','Breve y directa','Amigable y cercana','Formal y clara'].map(p=>`<option ${p===state.business.personality?'selected':''}>${p}</option>`).join('')}</select></div><div class="field"><label for="assistant-greeting">Saludo inicial</label><textarea id="assistant-greeting" name="greeting">${escapeHtml(state.business.greeting)}</textarea></div><div class="field"><label for="assistant-color">Color principal</label><input id="assistant-color" name="color" type="color" value="${safeColor(state.business.color)}" style="height:36px;padding:4px" /></div><label class="toggle-row"><span><strong>Asistente habilitado</strong><small>Visible para el widget web.</small></span><span class="toggle"><input name="enabled" type="checkbox" ${state.business.enabled?'checked':''} /><span></span></span></label><button class="btn btn-primary btn-sm" style="width:100%;margin-top:10px" type="submit">Guardar personalización</button></form></section><div class="side-note"><strong>Contexto protegido</strong><p>El asistente usa el contenido autorizado de este espacio y responde que no tiene el dato cuando no puede confirmarlo.</p></div><div class="side-note"><strong>Tomar los datos de un cliente</strong><p>Registrá un contacto manualmente en clientes potenciales. El widget guarda las consultas en la bandeja de este negocio.</p><button class="text-link" style="margin-top:8px" data-action="new-lead">+ Agregar contacto</button></div><div class="side-note" style="background:#fff5e6"><strong>Control de IA</strong><p>${apiAiConfigured?'La clave se lee desde el entorno del servidor y no se comparte con el navegador.':'Para activar la IA, agregá OPENAI_API_KEY al archivo .env y reiniciá el servidor.'}</p></div><button class="btn" style="width:100%" data-action="clear-chat">Limpiar conversación de prueba</button></aside></div>`;
  }

  function renderIntegrations() {
    const integrations = [
      ['◉','WhatsApp Business','Invitá a tus clientes a continuar por WhatsApp.','Pendiente'],['▦','Google Calendar','Consultá disponibilidad y gestioná reservas.','Pendiente'],['✳','Proveedor de IA','Conectá un modelo para conversaciones naturales y contextualizadas.','Opcional'],['▤','Base de datos','Los negocios, usuarios, contactos y chats se guardan en el servidor local.','Activa'],['⌂','Widget web','Instalá el asistente en una página web servida por esta instalación.','Listo para instalar'],['▱','Facturación','Planes, pagos y administración de suscripciones.','Pendiente']
    ];
    return `${pageHead('Integraciones', 'Conectá los servicios que hacen falta para llevar el asistente a producción.')}
      <div class="notice" style="margin-bottom:15px"><strong>Estado de las conexiones</strong>El widget web y la persistencia de datos ya funcionan. WhatsApp, agenda y cobros necesitan credenciales de sus proveedores.</div>
      <div class="grid integration-grid">${integrations.map((i,idx)=>`<article class="integration-card"><div class="integration-head"><div class="integration-brand">${i[0]}</div><div><strong>${i[1]}</strong><small>${i[3]}</small></div></div><p>${i[2]}</p><div class="integration-card-foot"><span class="status-pill ${idx===3||idx===4?'status-green':'status-muted'}">${i[3]}</span><button class="btn btn-sm ${idx===4?'btn-primary':''}" data-action="${idx===4?'widget-code':'integration-info'}" data-id="${idx}">${idx===4?'Copiar código':'Ver requisitos'}</button></div></article>`).join('')}</div>`;
  }

  function renderBilling() {
    return `${pageHead('Plan y uso', 'La gestión de suscripciones todavía no está activa.')}
      <div class="grid overview-grid"><section class="plan-card"><div class="eyebrow">ESPACIO PRIVADO</div><h2>Sin suscripción</h2><p>Esta instalación no procesa pagos. Tu cuenta y sus datos se guardan en el servidor local.</p><button class="btn" data-action="billing-info">Ver estado comercial</button></section>
      <section class="panel"><div class="panel-head"><div><h2 class="panel-title">Uso del espacio</h2><div class="panel-subtitle">Datos persistidos para este negocio</div></div></div>
        <div class="usage-item"><div class="usage-label"><span>Conversaciones guardadas</span><strong>${state.conversations.length}</strong></div><div class="usage-track"><span style="width:${Math.min(state.conversations.length*10,100)}%"></span></div></div>
        <div class="usage-item"><div class="usage-label"><span>Respuestas en tu contenido</span><strong>${state.faqs.length}</strong></div><div class="usage-track"><span style="width:${Math.min(state.faqs.length*8,100)}%;background:#4fa587"></span></div></div>
        <p class="usage-foot">Estos conteos describen el contenido de esta cuenta, no límites de un plan. ${apiAiConfigured?'El uso de tokens se controla en tu proyecto de OpenAI.':'No se usa IA externa hasta que agregues una clave al servidor.'}</p></section></div>
      <section class="panel" style="margin-top:15px"><div class="panel-head"><div><h2 class="panel-title">Funciones comerciales pendientes</h2><div class="panel-subtitle">Faltan los cobros y la consola global de SaaS</div></div></div><div class="grid integration-grid"><div class="connect-row"><div class="connect-icon">♙</div><div class="connect-copy"><strong>Cuentas por negocio</strong><small>Registro, inicio de sesión y aislamiento de datos</small></div><span class="status-pill status-green">Activa</span></div><div class="connect-row"><div class="connect-icon">▤</div><div class="connect-copy"><strong>Suscripciones</strong><small>Planes, checkout y facturas</small></div><span class="status-pill status-muted">Pendiente</span></div></div></section>`;
  }

  function openModal(title, description, body, options = {}) {
    modalRoot.innerHTML = `<div class="modal-backdrop" data-action="backdrop-close"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-head"><div><h2 id="modal-title">${title}</h2><p>${description}</p></div><button class="modal-close" data-action="close-modal" aria-label="Cerrar">×</button></div><div class="modal-body">${body}</div></section></div>`;
    modalRoot.querySelector('.modal').addEventListener('click', e=>e.stopPropagation());
    const focus = modalRoot.querySelector('input:not([type=hidden]),textarea,select'); if (focus) setTimeout(()=>focus.focus(),30);
    if (options.submit) modalRoot.querySelector('form')?.addEventListener('submit', options.submit);
  }
  function closeModal() { modalRoot.innerHTML = ''; }
  function field(label, name, value = '', type = 'text', placeholder = '', required = false) {
    return `<div class="field"><label for="field-${name}">${label}</label><input id="field-${name}" name="${name}" type="${type}" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" ${required ? 'required' : ''} /></div>`;
  }
  function openBusinessSettings() {
    const b=state.business;
    openModal('Datos del negocio','Esta información se guarda en el servidor y la usa tu asistente.',`<form id="business-form"><div class="field-grid">${field('Nombre del negocio','name',b.name,'text','',true)}${field('Rubro','industry',b.industry)}${field('Nombre del asistente','assistantName',b.assistantName,'text','',true)}${field('Teléfono o WhatsApp','phone',b.phone,'tel')}</div><div class="field"><label for="field-about">Descripción</label><textarea id="field-about" name="about">${escapeHtml(b.about)}</textarea></div><div class="field-grid">${field('Dirección','address',b.address)}${field('Horario','hours',b.hours)}</div><div class="field"><label for="field-payments">Medios de pago</label><textarea id="field-payments" name="payments">${escapeHtml(b.payments)}</textarea></div><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">Guardar cambios</button></div></form>`,{submit:e=>{e.preventDefault();const fd=new FormData(e.target);const name=String(fd.get('name')||'').trim();if(!name){showToast('Ingresá el nombre del negocio.');return;}for(const k of ['name','industry','assistantName','phone','about','address','hours','payments'])state.business[k]=String(fd.get(k)||'').trim();if(!state.business.assistantName)state.business.assistantName='Asistente';save();closeModal();render();showToast('Datos del negocio guardados en el servidor.');}});
  }
  function openFaqForm(faq = null) {
    openModal(faq?'Editar respuesta':'Agregar respuesta','Usá información confirmada por el negocio.',`<form id="faq-form"><div class="field"><label for="field-question">Pregunta frecuente</label><input id="field-question" name="question" required value="${escapeHtml(faq?.question||'')}" placeholder="¿Cómo puedo reservar?" /></div><div class="field"><label for="field-answer">Respuesta</label><textarea id="field-answer" name="answer" required placeholder="Escribí la respuesta exacta que puede dar el asistente.">${escapeHtml(faq?.answer||'')}</textarea></div><div class="field"><label for="field-category">Categoría</label><input id="field-category" name="category" value="${escapeHtml(faq?.category||'General')}" /></div><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">Guardar respuesta</button></div></form>`,{submit:e=>{e.preventDefault();const fd=new FormData(e.target);const item={id:faq?.id||`f${Date.now()}`,question:String(fd.get('question')).trim(),answer:String(fd.get('answer')).trim(),category:String(fd.get('category')||'General').trim()};if(faq)state.faqs=state.faqs.map(x=>x.id===faq.id?item:x);else state.faqs.unshift(item);save();closeModal();render();showToast(faq?'Respuesta actualizada.':'Respuesta guardada.');}});
  }
  function openServiceForm(service = null) {
    openModal(service?'Editar servicio':'Agregar servicio','Cargá el nombre, el precio vigente y la duración estimada.',`<form id="service-form"><div class="field-grid">${field('Nombre','name',service?.name||'','text','',true)}${field('Precio (ARS)','price',service?.price||'','number')}</div><div class="field"><label for="field-description">Descripción</label><textarea id="field-description" name="description" required>${escapeHtml(service?.description||'')}</textarea></div>${field('Duración en minutos','duration',service?.duration||60,'number')}<label class="toggle-row"><span><strong>Mostrar en la lista de servicios</strong><small>Visible para el asistente y el widget web.</small></span><span class="toggle"><input name="active" type="checkbox" ${service?.active===false?'':'checked'} /><span></span></span></label><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">Guardar servicio</button></div></form>`,{submit:e=>{e.preventDefault();const fd=new FormData(e.target);const item={id:service?.id||`s${Date.now()}`,name:String(fd.get('name')).trim(),price:Number(fd.get('price')||0),description:String(fd.get('description')).trim(),duration:Number(fd.get('duration')||0),active:fd.has('active')};if(!item.name){showToast('Ingresá el nombre del servicio.');return;}if(service)state.services=state.services.map(x=>x.id===service.id?item:x);else state.services.unshift(item);save();closeModal();render();showToast(service?'Servicio actualizado.':'Servicio agregado.');}});
  }
  function openLeadForm(lead = null, nameHint = '') {
    openModal(lead?'Datos del contacto':'Agregar cliente potencial',leadFromChat?'Registrá manualmente los datos para continuar la conversación.':'El contacto se guarda en el servidor de este espacio.',`<form id="lead-form">${field('Nombre','name',lead?.name||nameHint,'text','Nombre y apellido',true)}<div class="field-grid">${field('Teléfono','phone',lead?.phone||'','tel','+54 9…')}${field('Correo','email',lead?.email||'','email','nombre@correo.com')}</div><div class="field"><label for="field-need">¿Qué necesita?</label><textarea id="field-need" name="need">${escapeHtml(lead?.need||'')}</textarea></div><div class="field"><label for="field-status">Estado</label><select id="field-status" name="status">${['Nuevo','Contactado','Calificado','Cerrado'].map(x=>`<option ${x===(lead?.status||'Nuevo')?'selected':''}>${x}</option>`).join('')}</select></div><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">${lead?'Guardar':'Agregar contacto'}</button></div></form>`,{submit:e=>{e.preventDefault();const fd=new FormData(e.target);const item={id:lead?.id||`l${Date.now()}`,name:String(fd.get('name')).trim(),phone:String(fd.get('phone')).trim(),email:String(fd.get('email')).trim(),need:String(fd.get('need')).trim(),status:String(fd.get('status')),source:lead?.source||(leadFromChat?'Prueba de chat local':'Carga manual'),createdAt:lead?.createdAt||new Date().toISOString()};if(!item.name){showToast('Ingresá el nombre del contacto.');return;}if(lead)state.leads=state.leads.map(x=>x.id===lead.id?item:x);else state.leads.unshift(item);leadFromChat=false;save();closeModal();render();showToast(lead?'Contacto actualizado.':'Contacto agregado.');}});
  }
  function openOnboarding() {
    onboardingStep=1; renderOnboardingStep();
  }
  function renderOnboardingStep() {
    const b=state.business;
    const steps=`<div class="onboarding-steps"><span class="step-dot done">1</span><span class="step-line"></span><span class="step-dot ${onboardingStep===2?'done':''}">2</span><span class="step-line"></span><span class="step-dot ${state.onboardingComplete?'done':''}">✓</span></div>`;
    if(onboardingStep===1){
      openModal('Empecemos por tu negocio','Unos pocos datos preparan una mejor prueba del asistente.',`${steps}<form id="onboarding-form">${field('Nombre del negocio','name',b.name)}${field('Rubro','industry',b.industry)}<div class="field"><label for="field-about">¿A qué se dedica?</label><textarea id="field-about" name="about">${escapeHtml(b.about)}</textarea></div><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Ahora no</button><button class="btn btn-primary" type="submit">Siguiente →</button></div></form>`,{submit:e=>{e.preventDefault();const fd=new FormData(e.target);for(const k of ['name','industry','about'])state.business[k]=String(fd.get(k)||'').trim();save();onboardingStep=2;renderOnboardingStep();}});
    } else {
      openModal('Datos útiles para tus clientes','El asistente solo comunicará lo que cargues acá.',`${steps}<form id="onboarding-form">${field('Dirección','address',b.address)}${field('Horario de atención','hours',b.hours)}${field('Teléfono o WhatsApp','phone',b.phone,'tel')}<div class="field"><label for="field-greeting">Saludo inicial</label><textarea id="field-greeting" name="greeting">${escapeHtml(b.greeting)}</textarea></div><div class="modal-actions"><button class="btn" type="button" data-action="onboarding-back">← Atrás</button><button class="btn btn-primary" type="submit">Guardar configuración</button></div></form>`,{submit:e=>{e.preventDefault();const fd=new FormData(e.target);for(const k of ['address','hours','phone','greeting'])state.business[k]=String(fd.get(k)||'').trim();state.onboardingComplete=true;save();closeModal();render();showToast('Configuración inicial guardada en el servidor.');}});
    }
  }
  function integrationInfo(index) {
    const info=[
      ['WhatsApp Business','Requiere una cuenta de Meta Business, un número verificado, credenciales de la API y un servicio backend para enviar y recibir mensajes.'],
      ['Google Calendar','Requiere un proyecto de Google Cloud, OAuth, permisos del calendario y lógica en servidor para evitar reservas duplicadas.'],
      ['Proveedor de IA','Podés activarlo con OPENAI_API_KEY en el archivo .env del servidor. Sin esa clave, la app responde con preguntas frecuentes, servicios y datos confirmados.'],
      ['Base de datos','La app guarda usuarios, negocios, contenido, contactos y conversaciones en un archivo JSON del servidor. Para producción conviene moverlo a PostgreSQL y respaldarlo.'],
      ['Widget web','El script está disponible para instalar en páginas que puedan conectarse a este servidor. En producción, desplegá el servidor con HTTPS y usá el mismo dominio en el código de instalación.'],
      ['Facturación','Requiere configurar el proveedor de pagos, webhooks, catálogo de planes y una política de suscripción.']
    ][index];
    const active = index === 3;
    openModal(info[0],active?'Cómo funciona esta parte':'Requisitos de conexión',`<div class="notice" ${active?'style="background:#eaf7f1;color:#34745f"':''}><strong>${active?'Activa en esta instalación':'Estado: pendiente o configurable'}</strong>${escapeHtml(info[1])}</div><div class="modal-actions"><button class="btn btn-primary" type="button" data-action="close-modal">Entendido</button></div>`);
  }
  function showWidgetCode() {
    const snippet = `<script src="${location.origin}/widget.js" data-business="${state.publicId}" defer></script>`;
    openModal('Instalá el asistente','Pegá este código antes de cerrar el tag &lt;/body&gt; de tu sitio.',`<div class="widget-code" id="widget-snippet">${escapeHtml(snippet)}</div><div class="notice" style="margin-top:12px"><strong>Requisito</strong>El sitio que lo use debe poder comunicarse con este servidor. Para publicarlo en internet, desplegá Nexo con HTTPS y reemplazá el dominio local en el código.</div><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Cerrar</button><button class="btn btn-primary" type="button" data-action="copy-widget">Copiar código</button></div>`);
  }
  async function copyWidgetCode() {
    const snippet = `<script src="${location.origin}/widget.js" data-business="${state.publicId}" defer></script>`;
    try { await navigator.clipboard.writeText(snippet); showToast('Código copiado.'); }
    catch { showToast('Seleccioná y copiá el código del cuadro.'); }
  }

  function handleAction(action, target) {
    const id=target.dataset.id;
    if(action==='go-assistant') setView('assistant');
    else if(action==='business-settings') openBusinessSettings();
    else if(action==='new-faq') openFaqForm();
    else if(action==='edit-faq') openFaqForm(state.faqs.find(x=>x.id===id));
    else if(action==='delete-faq'){const f=state.faqs.find(x=>x.id===id);if(f&&confirm(`¿Eliminar la pregunta «${f.question}»?`)){state.faqs=state.faqs.filter(x=>x.id!==id);save();render();showToast('Respuesta eliminada.');}}
    else if(action==='new-service') openServiceForm();
    else if(action==='edit-service') openServiceForm(state.services.find(x=>x.id===id));
    else if(action==='new-lead'){leadFromChat=state.currentView==='assistant';openLeadForm();}
    else if(action==='lead-details'){leadFromChat=false;openLeadForm(state.leads.find(x=>x.id===id));}
    else if(action==='create-lead-from-thread'){const c=state.conversations.find(x=>x.id===id);leadFromChat=false;openLeadForm(null,c?.name||'');}
    else if(action==='select-conversation'){state.selectedConversation=id;render();}
    else if(action==='mark-resolved'){const c=state.conversations.find(x=>x.id===id);if(c){c.status=c.status==='Resuelta'?'Abierta':'Resuelta';save();render();showToast(c.status==='Resuelta'?'Conversación resuelta.':'Conversación reabierta.');}}
    else if(action==='onboarding') openOnboarding();
    else if(action==='onboarding-back'){onboardingStep=1;renderOnboardingStep();}
    else if(action==='close-modal') closeModal();
    else if(action==='backdrop-close'&&target.classList.contains('modal-backdrop')) closeModal();
    else if(action==='integration-info') integrationInfo(Number(id));
    else if(action==='widget-code') showWidgetCode();
    else if(action==='copy-widget') copyWidgetCode();
    else if(action==='auth-toggle'){authMode=authMode==='login'?'register':'login';renderAuth();}
    else if(action==='logout') logout();
    else if(action==='billing-info') openModal('Gestión comercial','La cuenta y el espacio privado ya funcionan en esta instalación. Para cobrar suscripciones hacen falta planes, checkout y webhooks del proveedor de pagos.',`<div class="context-block"><strong>Ya disponible</strong><span>Registro, inicio de sesión, contraseña cifrada y aislamiento por negocio.</span></div><div class="context-block"><strong>Por conectar</strong><span>Planes comerciales, pagos y administración de suscripciones.</span></div><div class="modal-actions"><button class="btn btn-primary" type="button" data-action="close-modal">Cerrar</button></div>`);
    else if(action==='suggestion'){const input=root.querySelector('#chat-form input[name=message]');if(input){input.value=target.dataset.text;sendSandboxMessage(input.value);input.value='';}}
    else if(action==='clear-chat'){state.sandboxMessages=[];state.conversations=state.conversations.filter(c=>c.id!=='sandbox');state.selectedConversation=state.conversations[0]?.id||'';save();render();showToast('Conversación local limpiada.');}
    else if(action==='help') openModal('Sobre Nexo','Esta instalación ya guarda usuarios y espacios en el servidor.',`<p style="font-size:10px;line-height:1.7;color:#748093;margin:3px 0 12px">Podés editar servicios y respuestas, revisar la bandeja, probar el asistente y copiar el código del widget para integrarlo en tu página.</p><div class="notice"><strong>Conexiones todavía pendientes</strong>La IA necesita una clave del servidor. WhatsApp, calendario y cobros requieren credenciales y configuración de sus propios proveedores.</div><div class="modal-actions"><button class="btn btn-primary" type="button" data-action="close-modal">Entendido</button></div>`);
    else if(action==='profile') openModal('Tu cuenta',`${escapeHtml(currentUser.name)} · ${escapeHtml(currentUser.email)}`,`<div class="notice"><strong>Espacio: ${escapeHtml(state.business.name)}</strong>Los datos de esta cuenta están separados de los demás espacios.</div><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Seguir trabajando</button><button class="btn btn-primary" type="button" data-action="logout">Cerrar sesión</button></div>`);
    else if(action==='notifications') showToast('No tenés notificaciones nuevas.');
  }

  async function sendSandboxMessage(raw) {
    const message=String(raw||'').trim();if(!message||sendingSandbox)return;
    sendingSandbox=true;
    const input=root.querySelector('#chat-form input[name=message]');
    const button=root.querySelector('#chat-form button[type=submit]');
    if(input){input.value='';input.disabled=true;}
    if(button){button.disabled=true;button.textContent='Enviando…';}
    try {
      await saveChain;
      const data=await apiRequest('/api/chat',{method:'POST',body:JSON.stringify({message})});
      state=data.workspace;render();
      const box=document.querySelector('#sandbox-messages');if(box)box.scrollTop=box.scrollHeight;
    } catch(error) {
      if(input)input.disabled=false;
      if(button){button.disabled=false;button.textContent='Enviar ↗';}
      showToast(error.message||'No se pudo enviar la consulta.');
    } finally {
      sendingSandbox=false;
    }
  }
  function sendHumanReply(form) {
    const id=form.dataset.id;const input=form.elements.reply;const text=input.value.trim();if(!text)return;
    const conv=state.conversations.find(c=>c.id===id);if(!conv)return;
    conv.messages.push({from:'human',text,time:new Date().toISOString()});conv.time=new Date().toISOString();if(conv.status==='Resuelta')conv.status='Abierta';save();render();showToast('Respuesta enviada; el visitante la verá en el widget.');
  }

  document.addEventListener('click', e=>{
    const view=e.target.closest('[data-view]');if(view){setView(view.dataset.view);return;}
    const action=e.target.closest('[data-action]');if(action)handleAction(action.dataset.action,action);
  });
  document.addEventListener('submit', e=>{
    if(e.target.id==='auth-form'){e.preventDefault();submitAuth(e.target);}
    else if(e.target.id==='chat-form'){e.preventDefault();const input=e.target.elements.message;sendSandboxMessage(input.value);}
    else if(e.target.id==='reply-form'){e.preventDefault();sendHumanReply(e.target);}
    else if(e.target.id==='assistant-settings-form'){e.preventDefault();const fd=new FormData(e.target);state.business.assistantName=String(fd.get('assistantName')||'').trim();state.business.personality=String(fd.get('personality')||'');state.business.greeting=String(fd.get('greeting')||'').trim();state.business.color=String(fd.get('color')||'#5968dc');state.business.enabled=fd.has('enabled');save();render();showToast('Personalización guardada en el servidor.');}
  });
  document.addEventListener('change',e=>{
    if(e.target.classList.contains('lead-status')){const l=state.leads.find(x=>x.id===e.target.dataset.id);if(l){l.status=e.target.value;save();showToast('Estado del contacto actualizado.');}}
  });
  document.addEventListener('input',e=>{
    if(e.target.id==='inbox-search'||e.target.classList.contains('section-search')){
      const pos=e.target.selectionStart;searchTerm=e.target.value;const view=state.currentView;render();const replacement=view==='inbox'?document.querySelector('#inbox-search'):document.querySelector('.section-search');if(replacement){replacement.focus();replacement.setSelectionRange(pos,pos);}
    }
  });
  document.querySelector('#global-search').addEventListener('keydown',e=>{
    if(e.key==='Enter'){const query=e.target.value.trim();setView('inbox',query);document.querySelector('#inbox-search')?.focus();}
  });
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape')closeModal();
    if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();const input=document.querySelector('#global-search');input.focus();input.select();}
  });
  initialize();
})();
