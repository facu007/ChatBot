(() => {
  let state = null;
  let currentUser = null;
  let apiAiConfigured = false;
  let apiAiProvider = 'none';
  let apiAiModel = '';
  let storageMode = 'local';
  let publicSignupEnabled = true;
  let inviteRequired = false;
  let authMode = 'login';
  let saveChain = Promise.resolve();
  let toastTimer;
  let liveSyncTimer = null;
  let onboardingStep = 1;
  let leadFromChat = false;
  let searchTerm = '';
  let selectedSocialChannel = 'whatsapp';
  let lastResearchSummary = null;
  let sendingSandbox = false;
  let isSaving = false;
  const root = document.querySelector('#view');
  const modalRoot = document.querySelector('#modal-root');
  const viewNames = {
    overview: 'Resumen',
    inbox: 'Bandeja',
    leads: 'Clientes potenciales',
    knowledge: 'Base de conocimiento',
    services: 'Servicios y precios',
    assistant: 'Tu asistente',
    social: 'Redes sociales',
    integrations: 'Integraciones',
    billing: 'Plan y uso'
  };

  function apiRequest(url, options = {}) {
    return fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) }
    }).then(async response => {
      let data = {};
      try { data = await response.json(); } catch { }
      if (!response.ok) throw new Error(data.error || 'No se pudo completar la solicitud.');
      return data;
    });
  }

  function workspacePayload() {
    return {
      business: state.business,
      services: state.services,
      faqs: state.faqs,
      knowledgeSources: state.knowledgeSources || [],
      leads: state.leads,
      conversations: state.conversations,
      sandboxMessages: state.sandboxMessages,
      selectedConversation: state.selectedConversation,
      currentView: state.currentView,
      onboardingComplete: state.onboardingComplete
    };
  }

  function save() {
    if (!state || !currentUser) return Promise.resolve();
    updateBusinessLabels();
    const payload = JSON.stringify(workspacePayload());
    isSaving = true;
    saveChain = saveChain
      .catch(() => { })
      .then(() => apiRequest('/api/workspace', { method: 'PUT', body: payload }))
      .then(data => {
        if (!data?.workspace || !state) return;
        if (data.workspace.business?.channels) {
          state.business.channels = data.workspace.business.channels;
        }
        mergeIncomingServerState(data.workspace, false);
        updateBusinessLabels();
      })
      .catch(error => showToast(error.message || 'No se pudo guardar el espacio.'))
      .finally(() => { isSaving = false; });
    return saveChain;
  }

  function mergeIncomingServerState(remote, notify = false) {
    if (!remote || !state) return false;
    let changed = false;
    let newHumanAlert = false;
    let newMsgCount = 0;

    const localLeadIds = new Set(state.leads.map(l => l.id));
    const newWidgetLeads = (remote.leads || []).filter(l => !localLeadIds.has(l.id));
    if (newWidgetLeads.length) {
      state.leads = [...newWidgetLeads, ...state.leads];
      changed = true;
    }

    const localConvMap = new Map(state.conversations.map(c => [c.id, c]));
    const addedConvs = [];
    for (const rc of (remote.conversations || [])) {
      const lc = localConvMap.get(rc.id);
      if (!lc) {
        addedConvs.push(rc);
        changed = true;
        newMsgCount += 1;
        if (rc.needsHuman) newHumanAlert = true;
        continue;
      }
      if ((rc.messages || []).length > (lc.messages || []).length) {
        lc.messages = rc.messages;
        lc.time = rc.time;
        lc.topic = rc.topic;
        lc.sentiment = rc.sentiment;
        lc.status = rc.status;
        lc.botPaused = rc.botPaused;
        lc.needsHuman = rc.needsHuman;
        changed = true;
        newMsgCount += 1;
        if (rc.needsHuman) newHumanAlert = true;
      }
      if (rc.rating && rc.rating !== lc.rating) {
        lc.rating = rc.rating;
        lc.ratingComment = rc.ratingComment || '';
        changed = true;
      }
    }
    if (addedConvs.length) {
      state.conversations = [...addedConvs, ...state.conversations];
    }

    if (notify && changed) {
      if (newHumanAlert) showToast('Un visitante solicitó hablar con una persona en la Bandeja.');
      else if (newWidgetLeads.length) showToast(`Nuevo cliente potencial recibido (${newWidgetLeads[0].name}).`);
      else if (newMsgCount > 0) showToast('Llegó un nuevo mensaje en la Bandeja.');
    }
    return changed;
  }

  function startLiveSync() {
    stopLiveSync();
    liveSyncTimer = setInterval(async () => {
      if (!currentUser || !state || isSaving || modalRoot.innerHTML.trim()) return;
      const active = document.activeElement;
      const isTyping = active && ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName);
      if (isTyping && active.id !== 'global-search') return;
      try {
        const data = await apiRequest('/api/workspace');
        if (mergeIncomingServerState(data.workspace, true)) {
          updateBusinessLabels();
          if (['overview', 'inbox', 'leads'].includes(state.currentView) && !isTyping) {
            render();
          }
        }
      } catch { }
    }, 6000);
  }

  function stopLiveSync() {
    if (liveSyncTimer) {
      clearInterval(liveSyncTimer);
      liveSyncTimer = null;
    }
  }

  function escapeHtml(value = '') {
    return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  }
  function money(amount) { return '$' + Number(amount || 0).toLocaleString('es-AR'); }
  function safeColor(value) { return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? value : '#348365'; }
  function dateLabel(value) {
    const d = new Date(value);
    const diff = Date.now() - d.getTime();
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
    const notifDot = document.querySelector('.icon-button i');
    if (notifDot) {
      const hasAlerts = state.conversations.some(c => c.needsHuman && c.status !== 'Resuelta');
      notifDot.style.display = hasAlerts ? 'block' : 'none';
    }
    if (currentUser) {
      document.querySelector('.profile-copy strong').textContent = currentUser.name;
      document.querySelector('.profile-copy small').textContent = currentUser.email;
      document.querySelector('.profile-avatar').textContent = initials(currentUser.name).slice(0, 1);
      document.querySelector('.top-avatar').textContent = initials(currentUser.name).slice(0, 1);
    }
  }

  function showToast(message) {
    const el = document.querySelector('#toast');
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2900);
  }

  function setView(view, nextSearch = '') {
    if (!viewNames[view]) return;
    state.currentView = view;
    searchTerm = nextSearch;
    document.querySelector('#global-search').value = nextSearch;
    document.querySelector('#top-title').textContent = viewNames[view];
    document.querySelectorAll('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.view === view));
    render();
    save();
  }

  function pageHead(title, description, action = '') {
    return `<div class="page-head"><div><div class="eyebrow">${escapeHtml(state.business.name)} <span style="color:#a0a8b5;font-weight:500;letter-spacing:0;text-transform:none">· ${storageMode === 'supabase' ? 'Supabase' : 'espacio privado'}</span></div><h1>${title}</h1><p>${description}</p></div>${action ? `<div class="page-actions">${action}</div>` : ''}</div>`;
  }

  function actionButton(text, action, primary = false, extra = '') {
    return `<button class="btn ${primary ? 'btn-primary' : ''}" data-action="${action}" ${extra}>${text}</button>`;
  }

  function render() {
    updateBusinessLabels();
    const views = {
      overview: renderOverview,
      inbox: renderInbox,
      leads: renderLeads,
      knowledge: renderKnowledge,
      services: renderServices,
      assistant: renderAssistant,
      social: renderSocial,
      integrations: renderIntegrations,
      billing: renderBilling
    };
    root.innerHTML = (views[state.currentView] || renderOverview)();
  }

  function renderAuth(error = '') {
    stopLiveSync();
    const authRoot = document.querySelector('#auth-screen');
    document.querySelector('#app-shell').hidden = true;
    authRoot.hidden = false;
    const registering = publicSignupEnabled && authMode === 'register';
    authRoot.innerHTML = `<div class="auth-story"><div class="auth-brand"><span class="brand-mark">n</span>nexo</div><div class="auth-story-copy"><div class="eyebrow">ATENCIÓN CONECTADA</div><h1>Tu negocio, siempre cerca de tus clientes.</h1><p>Centralizá consultas, documentos, respuestas con IA y contactos en un espacio sencillo para tu equipo.</p><div class="auth-benefits"><div class="auth-benefit"><span class="auth-check">✓</span>Base de conocimiento con FAQs, URLs y documentos</div><div class="auth-benefit"><span class="auth-check">✓</span>Widget web con sugerencias, historial y CSAT</div><div class="auth-benefit"><span class="auth-check">✓</span>Derivación a humano con pausa automática del bot</div><div class="auth-benefit"><span class="auth-check">✓</span>WhatsApp, Instagram y Messenger con IA</div></div></div><div class="auth-story-foot">Nexo · Atención inteligente para tu negocio.</div></div><div class="auth-form-side"><section class="auth-card"><h2>${registering ? 'Creá tu espacio' : 'Qué bueno verte'}</h2><p>${registering ? 'Registrá tu cuenta y empezá a configurar el asistente.' : 'Iniciá sesión para entrar al espacio de tu negocio.'}</p>${error ? `<div class="auth-error">${escapeHtml(error)}</div>` : ''}<form class="auth-form" id="auth-form">${registering ? `${field('Tu nombre', 'name', '', 'text', 'Nombre y apellido', true)}${field('Nombre del negocio', 'businessName', '', 'text', 'Por ejemplo, Estudio Norte', true)}` : ''}${field('Correo electrónico', 'email', '', 'email', 'nombre@correo.com', true)}${field('Contraseña', 'password', '', 'password', registering ? '10 caracteres como mínimo' : 'Tu contraseña', true)}${registering && inviteRequired ? field('Código de invitación', 'inviteCode', '', 'text', 'Código privado', true) : ''}${registering ? '<div class="field-hint">La contraseña debe tener al menos 10 caracteres.</div>' : ''}<button class="btn btn-primary auth-submit" type="submit">${registering ? 'Crear cuenta y espacio' : 'Iniciar sesión'} <span>→</span></button></form>${publicSignupEnabled ? `<div class="auth-switch">${registering ? '¿Ya tenés cuenta?' : '¿Todavía no tenés cuenta?'} <button data-action="auth-toggle">${registering ? 'Iniciá sesión' : 'Crear un espacio'}</button></div>` : ''}<div class="auth-local-note">Cada cuenta tiene un espacio privado aislado para organizar la atención de su negocio.</div></section></div>`;
  }

  function applySessionMeta(session) {
    apiAiConfigured = Boolean(session.aiConfigured);
    apiAiProvider = session.aiProvider || 'none';
    apiAiModel = session.aiModel || '';
    storageMode = session.storageMode || 'local';
    publicSignupEnabled = session.publicSignupEnabled !== false;
    inviteRequired = Boolean(session.inviteRequired);
  }

  async function enterApp(user, showSetup = false) {
    currentUser = user;
    const response = await apiRequest('/api/workspace');
    state = response.workspace;
    if (!Array.isArray(state.knowledgeSources)) state.knowledgeSources = [];
    if (!viewNames[state.currentView]) state.currentView = 'overview';
    document.querySelector('#auth-screen').hidden = true;
    document.querySelector('#app-shell').hidden = false;
    document.querySelector('#top-title').textContent = viewNames[state.currentView];
    document.querySelectorAll('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.view === state.currentView));
    render();
    startLiveSync();
    if (showSetup) setTimeout(openOnboarding, 120);
  }

  async function initialize() {
    if (location.protocol === 'file:') {
      const authRoot = document.querySelector('#auth-screen');
      document.querySelector('#app-shell').hidden = true;
      authRoot.hidden = false;
      authRoot.innerHTML = `<div class="auth-story"><div class="auth-brand"><span class="brand-mark">n</span>nexo</div><div class="auth-story-copy"><div class="eyebrow">INICIAR NEXO</div><h1>Abrí el panel desde el servidor.</h1><p>El archivo abierto directamente no puede comunicarse con la API. Iniciá el servidor local con <code>npm start</code>.</p><div class="auth-benefits"><a class="btn btn-primary" style="width:max-content;padding:12px 16px" href="http://127.0.0.1:3001">Abrir Nexo →</a></div></div><div class="auth-story-foot">No abras index.html directamente.</div></div><div class="auth-form-side"><section class="auth-card"><h2>Usá la dirección local</h2><p>Ejecutá <code>npm start</code> en la carpeta del proyecto y abrí la URL que aparece en la terminal.</p></section></div>`;
      return;
    }
    try {
      const session = await apiRequest('/api/auth/session');
      applySessionMeta(session);
      if (session.authenticated) { await enterApp(session.user); return; }
      renderAuth();
    } catch {
      renderAuth('No se puede conectar con el servidor. Iniciá la app con npm start y volvé a cargar esta página.');
    }
  }

  async function submitAuth(form) {
    const fd = new FormData(form);
    const registering = authMode === 'register';
    const body = { email: String(fd.get('email') || '').trim(), password: String(fd.get('password') || '') };
    if (registering) {
      body.name = String(fd.get('name') || '').trim();
      body.businessName = String(fd.get('businessName') || '').trim();
      if (inviteRequired) body.inviteCode = String(fd.get('inviteCode') || '').trim();
    }
    const button = form.querySelector('[type=submit]');
    button.disabled = true;
    button.textContent = registering ? 'Creando espacio…' : 'Ingresando…';
    try {
      const session = await apiRequest(registering ? '/api/auth/register' : '/api/auth/login', { method: 'POST', body: JSON.stringify(body) });
      applySessionMeta(session);
      await enterApp(session.user, registering);
    } catch (error) {
      renderAuth(error.message);
    }
  }

  async function logout() {
    stopLiveSync();
    try { await apiRequest('/api/auth/logout', { method: 'POST', body: '{}' }); } catch { }
    state = null;
    currentUser = null;
    closeModal();
    authMode = 'login';
    renderAuth();
  }

  function aiLabel() {
    if (!apiAiConfigured) return 'Modo conocimiento';
    const map = { openai: 'OpenAI', gemini: 'Gemini', openrouter: 'OpenRouter', 'openai-compatible': 'OpenRouter / IA' };
    return `${map[apiAiProvider] || 'IA'} (${apiAiModel || 'activo'})`;
  }

  function renderOverview() {
    const active = state.conversations.filter(c => c.status !== 'Resuelta').length;
    const needsHuman = state.conversations.filter(c => c.needsHuman && c.status !== 'Resuelta').length;
    const newLeads = state.leads.filter(l => l.status === 'Nuevo').length;
    const rated = state.conversations.filter(c => Number.isInteger(c.rating));
    const avgCsat = rated.length ? (rated.reduce((s, c) => s + c.rating, 0) / rated.length).toFixed(1) : '—';
    const totalChunks = (state.knowledgeSources || []).reduce((sum, s) => sum + (s.chunks?.length || 0), 0);
    const recent = [...state.conversations].sort((a, b) => new Date(b.time) - new Date(a.time)).slice(0, 4);

    const weekCounts = Array.from({ length: 7 }, (_, idx) => {
      const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0); dayStart.setDate(dayStart.getDate() - (6 - idx));
      const dayEnd = new Date(dayStart); dayEnd.setDate(dayEnd.getDate() + 1);
      return state.conversations.filter(c => new Date(c.time) >= dayStart && new Date(c.time) < dayEnd).length;
    });
    const max = Math.max(2, ...weekCounts);
    const bars = weekCounts.map((count, index) => `<div class="bar-group"><div class="bar ${index === 6 ? 'active' : ''}" style="height:${Math.max(4, count / max * 100)}%" title="${count} conversaciones"></div><div class="bar secondary" style="height:${Math.max(3, state.leads.filter(l => { const d = new Date(l.createdAt); return d.toDateString() === new Date(Date.now() - (6 - index) * 86400000).toDateString(); }).length / max * 60)}%" title="Clientes potenciales"></div></div>`).join('');

    const storageNotice = storageMode === 'supabase'
      ? `<div class="notice" style="margin-bottom:15px;background:#eef7f3;color:#34745f"><strong>Supabase conectado</strong>Tus usuarios, conversaciones, fuentes de conocimiento y leads se guardan de forma persistente en PostgreSQL.</div>`
      : `<div class="notice" style="margin-bottom:15px;background:#eef7f3;color:#34745f"><strong>Espacio activo (${storageMode === 'vercel-tmp' ? 'temporal en Vercel' : 'almacenamiento local'})</strong>${storageMode === 'vercel-tmp' ? 'Cargá SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY en Vercel para persistencia permanente.' : 'Los cambios se guardan en el servidor local. Podés conectar Supabase cuando subas a producción.'}</div>`;

    return `${pageHead(`Hola, ${escapeHtml(currentUser.name.split(/\s+/)[0])} 👋`, 'Este es el pulso de la atención de tu negocio.', `${actionButton('Probar widget real ↗', 'open-demo')}${actionButton('Probar asistente', 'go-assistant', true)}${actionButton('Ajustar negocio', 'business-settings')}`)}
      ${storageNotice}
      <div class="grid stats-grid">
        <div class="stat-card"><div class="stat-head">Conversaciones activas <span class="stat-icon">▤</span></div><div class="stat-value">${active}</div><div class="stat-foot">${needsHuman ? `<span class="trend" style="color:#b13c4b">${needsHuman} esperando humano</span>` : 'Sin alertas de derivación'}</div></div>
        <div class="stat-card"><div class="stat-head">Clientes potenciales <span class="stat-icon">♙</span></div><div class="stat-value">${state.leads.length}</div><div class="stat-foot">${newLeads} nuevos para contactar</div></div>
        <div class="stat-card"><div class="stat-head">Base de conocimiento <span class="stat-icon">▧</span></div><div class="stat-value">${state.faqs.length + (state.knowledgeSources || []).length}</div><div class="stat-foot">${state.faqs.length} FAQs · ${totalChunks} fragmentos web/docs</div></div>
        <div class="stat-card"><div class="stat-head">Satisfacción (CSAT) <span class="stat-icon">★</span></div><div class="stat-value">${avgCsat}${rated.length ? ' ★' : ''}</div><div class="stat-foot">${rated.length ? `Basado en ${rated.length} calificaciones` : 'Todavía sin calificaciones'}</div></div>
      </div>
      <div class="grid overview-grid">
        <section class="panel"><div class="panel-head"><div><h2 class="panel-title">Actividad reciente</h2><div class="panel-subtitle">Conversaciones y leads de los últimos 7 días</div></div><div class="chart-legend"><span><i class="legend-dot"></i>Conversaciones</span><span><i class="legend-dot light"></i>Clientes</span></div></div>
          <div class="chart-wrap"><div class="chart-grid"><span></span><span></span><span></span><span></span></div><div class="chart-bars">${bars}</div></div><div class="chart-days">${Array.from({ length: 7 }, (_, i) => { const d = new Date(); d.setDate(d.getDate() - (6 - i)); return `<span>${d.toLocaleDateString('es-AR', { weekday: 'short' }).replace('.', '')}</span>`; }).join('')}</div>
        </section>
        <section class="panel"><div class="panel-head"><div><h2 class="panel-title">Últimas conversaciones</h2><div class="panel-subtitle">Actualización automática en vivo</div></div><button class="text-link" data-view="inbox">Ver bandeja →</button></div>
          <div class="activity-list">${recent.length ? recent.map((c, i) => `<div class="activity-item" style="cursor:pointer" data-action="open-conversation" data-id="${escapeHtml(c.id)}"><div class="person-avatar ${i % 3 === 1 ? 'peach' : i % 3 === 2 ? 'green' : ''}">${escapeHtml(c.initials || initials(c.name))}</div><div class="activity-copy"><strong>${escapeHtml(c.name)} ${c.needsHuman ? '· 🔴 Humano' : ''}</strong><span>${escapeHtml(c.topic || c.messages.at(-1)?.text || 'Conversación')}</span></div><span class="activity-time">${dateLabel(c.time)}</span></div>`).join('') : emptyState('Todavía no hay conversaciones', 'Probá el asistente o abrí el widget demo para recibir consultas.')}</div>
        </section>
      </div>
      <div class="grid lower-grid">
        <section class="panel"><div class="panel-head"><div><h2 class="panel-title">Tu asistente</h2><div class="panel-subtitle">Respuestas con Mini-RAG + IA multi-proveedor</div></div><span class="status-pill ${apiAiConfigured ? 'status-green' : 'status-amber'}">${state.business.enabled ? escapeHtml(aiLabel()) : 'Desactivado'}</span></div>
          <div class="assistant-status"><div class="assistant-orb">✣</div><div class="assistant-status-copy"><strong>${escapeHtml(state.business.assistantName)} está ${state.business.enabled ? 'habilitado' : 'pausado'}</strong><span>${apiAiConfigured ? `Motor activo: ${escapeHtml(aiLabel())}.` : 'Sin clave de IA, responde usando tus FAQs, documentos, sitios importados y servicios.'}</span></div></div>
          <div class="setup-progress"><div class="progress-copy"><span>Configuración del espacio</span><strong>${setupProgress()}%</strong></div><div class="progress-track"><div class="progress-fill" style="width:${setupProgress()}%"></div></div><div class="setup-foot"><span>${state.faqs.length} FAQs · ${(state.knowledgeSources || []).length} fuentes · ${state.services.length} servicios</span><button data-action="onboarding">Continuar configuración →</button></div></div>
        </section>
        <section class="panel"><div class="panel-head"><div><h2 class="panel-title">Estado de la plataforma</h2><div class="panel-subtitle">Capacidades listas en tu instalación</div></div><button class="text-link" data-view="integrations">Ver todas</button></div>
          ${[
        ['▤', 'Base de datos', storageMode === 'supabase' ? 'Supabase (PostgreSQL) conectado' : 'Archivo local (listo para Supabase)', storageMode === 'supabase' ? 'Activa' : 'Local', storageMode === 'supabase'],
        ['✳', 'IA multi-proveedor', apiAiConfigured ? aiLabel() : 'OpenAI, Gemini o API compatible', apiAiConfigured ? 'Activa' : 'Opcional', apiAiConfigured],
        ['⌂', 'Widget web + CSAT', 'Historial, sugerencias y derivación a humano', 'Activa', true]
      ].map(x => `<div class="connect-row"><div class="connect-icon">${x[0]}</div><div class="connect-copy"><strong>${x[1]}</strong><small>${escapeHtml(x[2])}</small></div><span class="status-pill ${x[4] ? 'status-green' : 'status-muted'}">${x[3]}</span></div>`).join('')}
        </section>
      </div>`;
  }

  function setupProgress() {
    let points = 20;
    if (state.business.about) points += 15;
    if (state.business.hours && state.business.address) points += 15;
    if (state.services.length) points += 20;
    if (state.faqs.length || (state.knowledgeSources || []).length) points += 20;
    if (state.business.assistantName) points += 10;
    return state.onboardingComplete ? 100 : Math.min(points, 90);
  }

  function emptyState(title, text) {
    return `<div class="empty-state"><strong>${escapeHtml(title)}</strong><p>${escapeHtml(text)}</p></div>`;
  }

  function renderInbox() {
    const conversation = state.conversations.find(c => c.id === state.selectedConversation) || state.conversations[0];
    const list = state.conversations.filter(c => `${c.name} ${c.topic} ${c.status} ${c.sentiment || ''} ${c.messages.map(m => m.text).join(' ')}`.toLowerCase().includes(searchTerm.toLowerCase()));
    const agentFirstName = escapeHtml(currentUser?.name?.split(/\s+/)[0] || 'Equipo');
    const quickReplies = state.business.quickReplies || [];

    const chat = conversation ? `<div class="conversation-layout"><div class="conversation-list"><div class="conversation-list-head"><strong>Conversaciones</strong><p>${state.conversations.length} conversaciones · sincronizado</p><label class="toolbar-search"><span>⌕</span><input id="inbox-search" value="${escapeHtml(searchTerm)}" placeholder="Buscar conversación" /></label></div>${list.length ? list.map(c => `<div class="conversation-row ${c.id === conversation.id ? 'selected' : ''}" data-action="select-conversation" data-id="${escapeHtml(c.id)}"><div class="conversation-row-top"><div class="person-avatar">${escapeHtml(c.initials || initials(c.name))}</div><strong>${escapeHtml(c.name)}</strong><time>${dateLabel(c.time)}</time></div><p>${escapeHtml(c.messages.at(-1)?.text || c.topic || '')}</p><div class="badge-row" style="margin-left:36px">${c.channel ? `<span class="mini-badge">${escapeHtml(c.channel)}</span>` : ''}${c.needsHuman ? '<span class="mini-badge danger">Requiere humano</span>' : ''}${c.botPaused ? '<span class="mini-badge warn">Bot pausado</span>' : ''}${c.rating ? `<span class="mini-badge star">★ ${c.rating}/5</span>` : ''}</div></div>`).join('') : emptyState('No encontramos resultados', 'Probá con otro nombre o consulta.')}</div>
      <div class="conversation-thread"><div class="thread-head"><div class="person-avatar">${escapeHtml(conversation.initials || initials(conversation.name))}</div><div class="thread-head-copy"><strong>${escapeHtml(conversation.name)}</strong><small>${escapeHtml(conversation.channel || 'Web')} · ${escapeHtml(conversation.status)} · ${conversation.botPaused ? 'Control humano' : 'Bot activo'}</small></div><div class="thread-actions"><button class="btn btn-sm" data-action="toggle-bot-pause" data-id="${escapeHtml(conversation.id)}">${conversation.botPaused ? '▶ Reanudar bot' : '⏸ Pausar bot'}</button><button class="btn btn-sm" data-action="mark-resolved" data-id="${escapeHtml(conversation.id)}">${conversation.status === 'Resuelta' ? 'Reabrir' : '✓ Resolver'}</button><button class="btn btn-sm" data-action="create-lead-from-thread" data-id="${escapeHtml(conversation.id)}">♙ Lead</button></div></div>
        <div class="thread-body"><div class="thread-date">${new Date(conversation.time).toLocaleDateString('es-AR', { day: 'numeric', month: 'long' })}</div>${conversation.messages.map(m => `<div class="message ${m.from === 'human' ? 'outgoing' : ''} ${m.mode === 'derivacion' ? 'bot-system' : ''}"><div class="message-bubble">${escapeHtml(m.text)}</div><time>${new Date(m.time).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}${m.from === 'human' ? ` · ${agentFirstName}` : m.from === 'assistant' ? ` · ${escapeHtml(state.business.assistantName)}` : ''}</time></div>`).join('')}</div>
        ${quickReplies.length ? `<div class="quick-replies">${quickReplies.map(r => `<button type="button" class="quick-reply-chip" data-action="insert-quick-reply" data-text="${escapeHtml(r)}" title="${escapeHtml(r)}">${escapeHtml(r)}</button>`).join('')}</div>` : ''}
        <form class="thread-composer" id="reply-form" data-id="${escapeHtml(conversation.id)}"><input name="reply" required placeholder="Responder como persona (pausa el bot automáticamente)…" autocomplete="off" /><button class="btn btn-primary btn-sm" type="submit">Enviar ↗</button></form></div>
      <aside class="thread-context"><div class="context-title">Contexto</div><div class="context-block"><strong>${escapeHtml(conversation.name)}</strong><span>${escapeHtml(conversation.channel || 'Canal web')}<br>Último mensaje ${dateLabel(conversation.time)}</span></div><div class="context-block"><strong>Tema y sentimiento</strong><div class="badge-row"><span class="mini-badge">${escapeHtml(conversation.topic || 'Consulta general')}</span><span class="mini-badge ${conversation.sentiment === 'Urgente' ? 'danger' : conversation.sentiment === 'Positivo' ? 'ok' : ''}">${escapeHtml(conversation.sentiment || 'Neutral')}</span></div></div><div class="context-block"><strong>Estado del bot</strong><span>${conversation.botPaused ? 'Pausado: las respuestas las envía tu equipo.' : 'Activo: el asistente responde automáticamente.'}</span></div>${conversation.rating ? `<div class="context-block"><strong>Calificación del visitante</strong><span class="mini-badge star">★ ${conversation.rating} / 5</span>${conversation.ratingComment ? `<span style="display:block;margin-top:5px">${escapeHtml(conversation.ratingComment)}</span>` : ''}</div>` : ''}<div class="context-block"><strong>Nota interna (solo equipo)</strong><form class="note-form" id="note-form" data-id="${escapeHtml(conversation.id)}"><textarea name="notes" placeholder="Anotá contexto interno para tu equipo…">${escapeHtml(conversation.notes || '')}</textarea><button class="btn btn-sm" type="submit" style="width:100%">Guardar nota</button></form></div></aside></div>` : emptyState('Sin conversaciones', 'Probá el asistente o abrí /demo para generar una conversación real.');
    return `${pageHead('Bandeja de entrada', 'Atendé consultas en vivo, pausá el bot cuando tomás el control y dejá notas internas.', `${actionButton('Probar widget ↗', 'open-demo')}${actionButton('Probar asistente', 'go-assistant', true)}`)}${chat}`;
  }

  function renderLeads() {
    const rows = state.leads.filter(l => `${l.name} ${l.need} ${l.phone} ${l.email}`.toLowerCase().includes(searchTerm.toLowerCase()));
    const table = rows.length ? `<div class="table-wrap"><table><thead><tr><th>Contacto</th><th>Necesidad</th><th>Origen</th><th>Fecha</th><th>Estado</th><th></th></tr></thead><tbody>${rows.map(l => `<tr><td><div class="td-person"><div class="person-avatar">${escapeHtml(initials(l.name))}</div><div><strong>${escapeHtml(l.name)}</strong><div style="font-size:8px;color:#9aa3b0;margin-top:3px">${escapeHtml(l.email || l.phone || 'Sin contacto')}</div></div></div></td><td>${escapeHtml(l.need)}</td><td>${escapeHtml(l.source)}</td><td>${dateLabel(l.createdAt)}</td><td><select class="filter-select lead-status" data-id="${escapeHtml(l.id)}" aria-label="Estado de ${escapeHtml(l.name)}">${['Nuevo', 'Contactado', 'Calificado', 'Cerrado'].map(s => `<option ${s === l.status ? 'selected' : ''}>${s}</option>`).join('')}</select></td><td><button class="row-action" data-action="lead-details" data-id="${escapeHtml(l.id)}" aria-label="Ver datos">···</button></td></tr>`).join('')}</tbody></table></div>` : emptyState('Todavía no hay clientes potenciales', 'Los contactos del widget y los que agregue tu equipo aparecerán acá.');
    return `${pageHead('Clientes potenciales', 'Personas interesadas en tus servicios, listas para continuar la conversación.', `${actionButton('⬇ Exportar CSV', 'export-leads')}${actionButton('+ Agregar contacto', 'new-lead', true)}`)}
      <div class="grid stats-grid"><div class="stat-card"><div class="stat-head">Total de contactos <span class="stat-icon">♙</span></div><div class="stat-value">${state.leads.length}</div><div class="stat-foot">Guardados en ${storageMode === 'supabase' ? 'Supabase' : 'el servidor'}</div></div><div class="stat-card"><div class="stat-head">Nuevos <span class="stat-icon">✳</span></div><div class="stat-value">${state.leads.filter(l => l.status === 'Nuevo').length}</div><div class="stat-foot">Pendientes de contactar</div></div><div class="stat-card"><div class="stat-head">Contactados <span class="stat-icon">↗</span></div><div class="stat-value">${state.leads.filter(l => l.status === 'Contactado').length}</div><div class="stat-foot">Estado actualizado por tu equipo</div></div><div class="stat-card"><div class="stat-head">Con email <span class="stat-icon">✉</span></div><div class="stat-value">${state.leads.filter(l => l.email).length}</div><div class="stat-foot">Contactos con correo cargado</div></div></div>
      <section class="panel table-panel"><div class="table-toolbar"><h2>Todos los contactos</h2><label class="toolbar-search"><span>⌕</span><input class="section-search" placeholder="Buscar persona" value="${escapeHtml(searchTerm)}" /></label></div>${table}</section>`;
  }

  function renderKnowledge() {
    const sources = state.knowledgeSources || [];
    const filteredSources = sources.filter(s => `${s.title} ${s.url}`.toLowerCase().includes(searchTerm.toLowerCase()));
    const filteredFaqs = state.faqs.filter(f => `${f.question} ${f.answer} ${f.category}`.toLowerCase().includes(searchTerm.toLowerCase()));

    return `${pageHead('Base de conocimiento', 'Entrená a tu asistente con preguntas frecuentes, tus redes sociales, páginas web y documentos del negocio.', `${actionButton('◎ Leer redes sociales', 'go-social')}${actionButton('🌐 Importar URL', 'import-url')}${actionButton('📄 Subir documento', 'import-doc')}${actionButton('＋ Agregar FAQ', 'new-faq', true)}`)}
      <div class="content-layout"><div>
        <div class="section-subhead"><h2>Redes sociales, sitios web y documentos (${sources.length})</h2><span>Indexados en fragmentos para búsqueda Mini-RAG</span></div>
        <section class="source-grid">${filteredSources.length ? filteredSources.map(s => `<article class="source-card"><div class="source-icon">${s.type === 'social' ? '◎' : s.type === 'url' ? '🌐' : '📄'}</div><div class="source-copy"><strong>${escapeHtml(s.title)}</strong><small>${s.type === 'social' ? 'Red social sincronizada' : s.type === 'url' ? escapeHtml(s.url) : 'Documento / texto'} · ${(s.chunks || []).length} fragmentos · ${dateLabel(s.updatedAt)}</small></div><button class="row-action" data-action="delete-source" data-id="${escapeHtml(s.id)}" aria-label="Eliminar fuente">×</button></article>`).join('') : `<div class="panel" style="padding:16px;color:#7d8d83;font-size:11px">Todavía no importaste redes sociales, sitios web ni documentos. Usá <strong>Leer redes sociales</strong>, <strong>Importar URL</strong> o <strong>Subir documento</strong>.</div>`}</section>
        <div class="section-subhead"><h2>Preguntas frecuentes (${state.faqs.length})</h2><span>Respuestas exactas prioritarias</span></div>
        <section class="faq-list">${filteredFaqs.length ? filteredFaqs.map(f => `<article class="faq-card"><div class="faq-card-top"><strong>${escapeHtml(f.question)}</strong><button class="row-action" data-action="edit-faq" data-id="${escapeHtml(f.id)}" aria-label="Editar respuesta">✎</button><button class="row-action" data-action="delete-faq" data-id="${escapeHtml(f.id)}" aria-label="Eliminar respuesta">×</button></div><p>${escapeHtml(f.answer)}</p><div class="faq-meta">${escapeHtml(f.category || 'General')} · Disponible para el asistente y el widget</div></article>`).join('') : emptyState('No hay preguntas frecuentes cargadas', 'Agregá respuestas confirmadas del negocio.')}</section>
      </div>
      <aside><div class="side-note"><strong>Cómo busca tu asistente</strong><p>Con cada pregunta del visitante, Nexo recupera los fragmentos más relevantes de tus URLs, documentos, FAQs y servicios antes de responder.</p></div><div class="side-note"><strong>Seguridad al importar URLs</strong><p>El servidor valida que la dirección sea pública (bloquea redes internas y localhost) y limpia scripts y etiquetas HTML automáticamente.</p></div><div class="side-note" style="background:#fff5e6"><strong>Motor de respuestas</strong><p>${apiAiConfigured ? `Usando ${escapeHtml(aiLabel())} con tus fuentes como contexto.` : 'En modo conocimiento busca coincidencias directas en FAQs, documentos importados y servicios.'}</p></div></aside></div>`;
  }

  function renderServices() {
    const list = state.services.filter(s => `${s.name} ${s.description}`.toLowerCase().includes(searchTerm.toLowerCase()));
    return `${pageHead('Servicios y precios', 'Mantené la oferta y los valores que el asistente puede comunicar.', actionButton('＋ Agregar servicio', 'new-service', true))}
      <div class="panel" style="margin-bottom:15px"><div class="panel-head" style="margin:0"><div><h2 class="panel-title">${list.length} servicios</h2><div class="panel-subtitle">Precios en pesos argentinos · editables por vos</div></div><label class="toolbar-search"><span>⌕</span><input class="section-search" value="${escapeHtml(searchTerm)}" placeholder="Buscar servicio" /></label></div></div>
      <div class="service-list">${list.length ? list.map((s, i) => `<article class="service-card"><div class="service-thumb">${['✂', '✳', '❋', '◈'][i % 4]}</div><div class="service-copy"><strong>${escapeHtml(s.name)}</strong><p>${escapeHtml(s.description)}</p></div><div class="service-price">${money(s.price)}<small>${Number(s.duration) || 0} min</small></div><span class="status-pill ${s.active ? 'status-green' : 'status-muted'}">${s.active ? 'Visible' : 'Oculto'}</span><button class="row-action" data-action="edit-service" data-id="${escapeHtml(s.id)}" aria-label="Editar servicio">✎</button></article>`).join('') : emptyState('No hay servicios con ese término', 'Agregá servicios y precios confirmados.')}</div>
      <p class="field-hint" style="margin-top:14px">Los cambios se guardan en el servidor y el widget consulta estos precios al responder.</p>`;
  }

  function renderAssistant() {
    const msgs = state.sandboxMessages;
    const b = state.business;
    const chips = (b.suggestions && b.suggestions.length) ? b.suggestions : ['¿Qué horarios tienen?', '¿Cuáles son los precios?', 'Quiero hablar con una persona'];
    return `${pageHead('Tu asistente', 'Probá el chat y personalizá comportamiento, alcance estricto de servicio y widget web.', `${actionButton('Probar conexión IA', 'test-ai')}${actionButton('Probar widget real ↗', 'open-demo')}${actionButton('Copiar código', 'widget-code')}<span class="status-pill ${apiAiConfigured ? 'status-green' : 'status-amber'}">${escapeHtml(aiLabel())}</span>`)}
      <div class="content-layout"><div><div class="chat-preview" style="--assistant-color:${safeColor(b.color)}"><div class="chat-preview-head"><div class="assistant-orb">✣</div><div><strong>${escapeHtml(b.assistantName)}</strong><small>${escapeHtml(b.name)} · prueba en vivo</small></div></div>
        <div class="chat-messages" id="sandbox-messages"><p class="chat-note">${escapeHtml(b.greeting)}</p>${msgs.map(m => `<div class="chat-bubble ${m.from === 'user' ? 'user' : ''}">${escapeHtml(m.text)}${m.from === 'assistant' ? `<small style="display:block;opacity:.7;margin-top:5px;font-size:8px">${m.mode === 'ia' ? 'Respuesta con IA' : m.mode === 'derivacion' ? 'Derivación a humano' : 'Respuesta con conocimiento'}</small>` : ''}</div>`).join('')}</div>
        <form id="chat-form" class="chat-input-row"><input name="message" placeholder="Escribí una consulta…" autocomplete="off" required /><button class="btn btn-primary btn-sm" type="submit" aria-label="Enviar consulta">Enviar ↗</button></form></div>
        <div class="suggestion-chips">${chips.map(q => `<button class="suggestion-chip" data-action="suggestion" data-text="${escapeHtml(q)}">${escapeHtml(q)}</button>`).join('')}</div>
        <div style="margin-top:12px"><button class="btn btn-sm" data-action="clear-chat">Limpiar conversación de prueba</button></div>
      </div><aside><section class="panel form-panel" style="padding:15px;margin-bottom:12px"><div class="panel-head"><div><h2 class="panel-title">Personalidad y widget</h2><div class="panel-subtitle">Se aplica al instante en tu sitio</div></div></div><form id="assistant-settings-form">
        <div class="field"><label for="assistant-name">Nombre del asistente</label><input id="assistant-name" name="assistantName" value="${escapeHtml(b.assistantName)}" required /></div>
        <div class="field-grid"><div class="field"><label for="assistant-personality">Personalidad</label><select id="assistant-personality" name="personality">${['Cálida y profesional', 'Breve y directa', 'Amigable y cercana', 'Formal y clara'].map(p => `<option ${p === b.personality ? 'selected' : ''}>${p}</option>`).join('')}</select></div><div class="field"><label for="widget-position">Posición</label><select id="widget-position" name="widgetPosition"><option value="right" ${b.widgetPosition !== 'left' ? 'selected' : ''}>Derecha</option><option value="left" ${b.widgetPosition === 'left' ? 'selected' : ''}>Izquierda</option></select></div></div>
        <div class="field"><label for="assistant-greeting">Saludo inicial</label><textarea id="assistant-greeting" name="greeting">${escapeHtml(b.greeting)}</textarea></div>
        <div class="field"><label for="assistant-proactive">Burbuja proactiva (opcional)</label><input id="assistant-proactive" name="proactiveMessage" value="${escapeHtml(b.proactiveMessage || '')}" placeholder="¿Tenés alguna consulta? Escribinos acá." /></div>
        <div class="field"><label for="assistant-suggestions">Sugerencias iniciales (una por línea)</label><textarea id="assistant-suggestions" name="suggestions" placeholder="¿Qué horarios tienen?&#10;¿Cuáles son los precios?">${escapeHtml((b.suggestions || []).join('\n'))}</textarea></div>
        <div class="field"><label for="assistant-instructions">Instrucciones extra para la IA</label><textarea id="assistant-instructions" name="customInstructions" placeholder="Ej: Ofrecé siempre dejar el teléfono si piden presupuesto a medida.">${escapeHtml(b.customInstructions || '')}</textarea></div>
        <div class="field"><label for="assistant-handoff">Mensaje al derivar a humano</label><textarea id="assistant-handoff" name="handoffMessage">${escapeHtml(b.handoffMessage || '')}</textarea></div>
        <div class="field"><label for="assistant-offtopic">Respuesta ante preguntas fuera del servicio</label><textarea id="assistant-offtopic" name="offTopicMessage" placeholder="Solo puedo responder consultas sobre nuestros servicios.">${escapeHtml(b.offTopicMessage || '')}</textarea></div>
        <label class="toggle-row"><span><strong>Solo responder sobre el servicio</strong><small>Rechaza preguntas ajenas al negocio y sus servicios.</small></span><span class="toggle"><input name="strictServiceOnly" type="checkbox" ${b.strictServiceOnly !== false ? 'checked' : ''} /><span></span></span></label>
        <label class="toggle-row"><span><strong>Leer página web del injerto (widget)</strong><small>Al incrustar el widget en tu web, la IA lee la página que ve el cliente.</small></span><span class="toggle"><input name="readHostPage" type="checkbox" ${b.readHostPage !== false ? 'checked' : ''} /><span></span></span></label>
        <div class="field"><label for="assistant-domains">Dominios permitidos (opcional, uno por línea)</label><textarea id="assistant-domains" name="allowedDomains" placeholder="mitienda.com&#10;www.mitienda.com">${escapeHtml((b.allowedDomains || []).join('\n'))}</textarea><span class="field-hint">Dejalo vacío para permitir incrustar el widget en cualquier sitio.</span></div>
        <div class="field"><label for="assistant-color">Color principal</label><input id="assistant-color" name="color" type="color" value="${safeColor(b.color)}" style="height:36px;padding:4px" /></div>
        <label class="toggle-row"><span><strong>Asistente habilitado</strong><small>Visible para el widget web.</small></span><span class="toggle"><input name="enabled" type="checkbox" ${b.enabled ? 'checked' : ''} /><span></span></span></label>
        <button class="btn btn-primary btn-sm" style="width:100%;margin-top:10px" type="submit">Guardar personalización</button>
      </form></section></aside></div>`;
  }

  function renderSocial() {
    const ch = state.business.channels || {};
    const sources = state.knowledgeSources || [];
    const networks = [
      {
        key: 'whatsapp',
        name: 'WhatsApp Business',
        short: 'WhatsApp',
        icon: 'W',
        cls: 'wa',
        idField: 'phoneNumberId',
        idLabel: 'Número de identificación (Phone Number ID)',
        idPlaceholder: 'Ej: 123456789012345',
        urlPlaceholder: 'https://wa.me/54911... o tu catálogo/Linktree',
        bioPlaceholder: 'Pegá acá tu descripción de WhatsApp Business, catálogo de servicios, precios y horarios…',
        steps: [
          'Entrá a developers.facebook.com → tu app de negocio → WhatsApp → Configuration.',
          'Pegá la Dirección de conexión y el Código de verificación de abajo, y activá la casilla «messages».',
          'Copiá tu Phone Number ID y tu Access Token en el formulario y hacé clic en «Probar conexión».'
        ]
      },
      {
        key: 'instagram',
        name: 'Instagram DM',
        short: 'Instagram',
        icon: 'IG',
        cls: 'ig',
        idField: 'accountId',
        idLabel: 'ID de cuenta de Instagram Profesional (opcional)',
        idPlaceholder: 'Ej: 17841400000000000 (podés dejarlo vacío)',
        urlPlaceholder: 'https://instagram.com/tunegocio o tu Linktree',
        bioPlaceholder: 'Pegá acá tu biografía de Instagram, historias destacadas, promos y precios publicados…',
        steps: [
          'Asegurate de que tu Instagram sea cuenta Profesional (Empresa o Creador) vinculada a tu Página de Facebook.',
          'En developers.facebook.com → Webhooks → Instagram, pegá la Dirección de conexión y el Código de verificación y suscribite a «messages».',
          'Pegá tu Access Token de Meta abajo, probá la conexión y luego tocá «Leer perfil y publicaciones».'
        ]
      },
      {
        key: 'messenger',
        name: 'Facebook Messenger',
        short: 'Facebook',
        icon: 'f',
        cls: 'ms',
        idField: 'pageId',
        idLabel: 'ID de tu Página de Facebook (opcional)',
        idPlaceholder: 'Ej: 109876543210987 (podés dejarlo vacío)',
        urlPlaceholder: 'https://facebook.com/tunegocio o tu web',
        bioPlaceholder: 'Pegá acá la información de tu Página de Facebook, horarios, dirección y publicaciones clave…',
        steps: [
          'Entrá a developers.facebook.com → tu app → Messenger → Settings → Webhooks.',
          'Pegá la Dirección de conexión y el Código de verificación de abajo, elegí tu Página y activá «messages».',
          'Generá el Page Access Token, pegalo abajo y hacé clic en «Probar conexión».'
        ]
      },
      {
        key: 'website',
        name: 'Página web (Injerto)',
        short: 'Sitio web',
        icon: '🌐',
        cls: 'web',
        urlPlaceholder: 'https://tunegocio.com (lee inicio + subpáginas como /servicios, /precios, /contacto)',
        bioPlaceholder: 'O pegá acá texto de tu web si tu página requiere inicio de sesión…',
        steps: []
      }
    ];

    const hasToken = c => Boolean(c?.hasAccessToken || c?.accessToken);
    const activeNet = networks.find(n => n.key === selectedSocialChannel) || networks[0];
    const isWebsite = activeNet.key === 'website';
    const cfg = isWebsite ? { profileUrl: state.business.websiteUrl || '' } : (ch[activeNet.key] || {});
    const syncedSource = isWebsite
      ? sources.find(s => s.type === 'url')
      : sources.find(s => s.type === 'social' && s.platform === activeNet.key);
    const isConnected = isWebsite
      ? Boolean(state.business.enabled)
      : Boolean(cfg.enabled && hasToken(cfg) && (activeNet.key !== 'whatsapp' || cfg.phoneNumberId));
    const webhookUrl = `${location.origin}/api/webhooks/meta/${state.publicId}`;
    const verifyToken = ch.metaVerifyToken || '';
    const widgetSnippet = `<script src="${location.origin}/widget.js" data-business="${state.publicId}" defer></script>`;

    const tabs = networks.map(n => {
      const nWeb = n.key === 'website';
      const nCfg = ch[n.key] || {};
      const nConnected = nWeb ? Boolean(state.business.enabled) : Boolean(nCfg.enabled && hasToken(nCfg) && (n.key !== 'whatsapp' || nCfg.phoneNumberId));
      const nSynced = nWeb ? sources.find(s => s.type === 'url') : sources.find(s => s.type === 'social' && s.platform === n.key);
      return `<button type="button" class="social-tab ${n.key === activeNet.key ? 'active' : ''}" data-action="select-social" data-id="${n.key}">
        <div class="social-tab-icon ${n.cls}">${n.icon}</div>
        <div class="social-tab-copy">
          <strong>${n.name}</strong>
          <small>${nWeb ? (state.business.readHostPage !== false ? 'Lee tu web en vivo' : 'Widget web listo') : (nConnected ? `Conectado${nCfg.verifiedName ? ` · ${escapeHtml(nCfg.verifiedName)}` : ''}` : 'Pendiente de conectar')} · ${nSynced ? `${nSynced.chunks.length} datos` : 'Sin leer'}</small>
        </div>
        <span class="status-pill ${nConnected ? 'status-green' : 'status-muted'}">${nConnected ? 'Activo' : 'Configurar'}</span>
      </button>`;
    }).join('');

    const step2Html = isWebsite
      ? `<section class="wizard-card">
          <div class="wizard-step-head">
            <span class="wizard-num done">2</span>
            <div><h2>Injertá Nexo en tu página web</h2><p>Pegá esta única línea antes de <code>&lt;/body&gt;</code>. El widget responde a tus clientes y lee automáticamente el contenido visible de la página donde estén navegando.</p></div>
          </div>
          <div class="embed-preview" style="margin-bottom:12px">${escapeHtml(widgetSnippet)}</div>
          <div class="inline-actions" style="margin-bottom:14px">
            <button type="button" class="btn btn-primary btn-sm" data-action="copy-text" data-text="${escapeHtml(widgetSnippet)}">Copiar código de injerto</button>
            <button type="button" class="btn btn-sm" data-action="open-demo">Probar widget real ↗</button>
          </div>
          <form id="website-embed-form">
            <label class="toggle-row"><span><strong>Leer automáticamente la página web del visitante</strong><small>Cuando el widget está injertado en tu web (HTML, WordPress, React, Tiendanube, etc.), envía de forma segura el contenido visible de esa página para que la IA responda sobre el servicio que el cliente está viendo.</small></span><span class="toggle"><input name="readHostPage" type="checkbox" ${state.business.readHostPage !== false ? 'checked' : ''} /><span></span></span></label>
            <button class="btn btn-sm" type="submit" style="margin-top:8px">Guardar preferencia del injerto</button>
          </form>
        </section>`
      : `<section class="wizard-card">
          <div class="wizard-step-head">
            <span class="wizard-num ${isConnected ? 'done' : ''}">2</span>
            <div><h2>Conectar respuestas automáticas en ${activeNet.name}</h2><p>Seguí estos 3 pasos una sola vez para que el bot conteste tus mensajes entrantes.</p></div>
          </div>
          <ul class="simple-checklist">${activeNet.steps.map((st, idx) => `<li><b>${idx + 1}</b><span>${escapeHtml(st)}</span></li>`).join('')}</ul>
          <form id="social-connect-form" data-channel="${activeNet.key}">
            <div class="field">
              <label>Dirección de conexión (Webhook URL para pegar en Meta)</label>
              <div class="copy-row"><input readonly value="${escapeHtml(webhookUrl)}" /><button type="button" class="btn btn-sm" data-action="copy-text" data-text="${escapeHtml(webhookUrl)}">Copiar</button></div>
            </div>
            <div class="field">
              <label>Código de verificación (Verify Token para pegar en Meta)</label>
              <div class="copy-row"><input name="metaVerifyToken" value="${escapeHtml(verifyToken)}" required /><button type="button" class="btn btn-sm" data-action="copy-text" data-text="${escapeHtml(verifyToken)}">Copiar</button></div>
            </div>
            ${field(activeNet.idLabel, activeNet.idField, cfg[activeNet.idField] || '', 'text', activeNet.idPlaceholder, activeNet.key === 'whatsapp')}
            ${field(`Clave de acceso (Access Token de ${activeNet.short})`, 'accessToken', '', 'password', hasToken(cfg) ? `Guardado (${cfg.accessTokenMasked || 'cifrado'}) — dejalo vacío para conservarlo` : 'Pegá tu token de Meta (EAAG...)')}
            <details class="advanced-box" ${ch.hasMetaAppSecret ? '' : 'open'}><summary>Seguridad del webhook (Meta App Secret ${ch.hasMetaAppSecret ? '· ✓ Guardado' : '· obligatorio en producción'})</summary>${field('Meta App Secret (valida la firma HMAC-SHA256 de Meta)', 'metaAppSecret', '', 'password', ch.hasMetaAppSecret ? 'Guardado y cifrado — dejalo vacío para conservarlo' : 'Pegá tu App Secret desde Meta Developers → Settings → Basic')}<span class="field-hint">En producción (Vercel), Nexo rechaza webhooks sin firma válida por seguridad.</span></details>
            <label class="toggle-row"><span><strong>Activar bot automático en ${activeNet.short}</strong><small>Contesta solo consultas del servicio y se pausa si respondés vos desde la Bandeja.</small></span><span class="toggle"><input name="enabled" type="checkbox" ${cfg.enabled ? 'checked' : ''} /><span></span></span></label>
            <div class="inline-actions">
              <button type="button" class="btn" data-action="verify-social" data-id="${activeNet.key}">✓ Probar conexión</button>
              <button class="btn btn-primary" type="submit">Guardar configuración</button>
            </div>
          </form>
        </section>`;

    return `${pageHead('Conectar redes y página web', 'Configurá WhatsApp, Instagram, Facebook y tu sitio web en pasos simples para que la IA saque información real y responda consultas.', actionButton('Simular mensaje de cliente', 'simulate-social'))}
      <div class="social-selector">${tabs}</div>
      <div class="wizard-grid">
        <div>
          <section class="wizard-card">
            <div class="wizard-step-head">
              <span class="wizard-num ${syncedSource ? 'done' : ''}">1</span>
              <div><h2>${isWebsite ? 'Escanear tu página web y autocompletar negocio' : `Investigar ${activeNet.short} y autocompletar negocio`}</h2><p>${isWebsite ? 'Pegá la dirección de tu web: Nexo recorre la portada y hasta 4 subpáginas (/servicios, /precios, /contacto, /faq) para extraer tus datos.' : 'Pegá el link de tu red (o tu Linktree/web) para que la IA investigue y complete tus datos, servicios y FAQs automáticamente.'}</p></div>
            </div>
            ${lastResearchSummary ? `<div class="synced-box"><strong>✨ Investigación completada (${escapeHtml(lastResearchSummary.sourceTitle || activeNet.short)}${lastResearchSummary.pagesCrawled > 1 ? ` · ${lastResearchSummary.pagesCrawled} páginas leídas` : ''})</strong><p>${lastResearchSummary.filledFields.length ? `Campos completados: <strong>${escapeHtml(lastResearchSummary.filledFields.join(', '))}</strong>` : 'Los datos del negocio ya estaban completos'}${lastResearchSummary.addedServices ? ` · +${lastResearchSummary.addedServices} servicios` : ''}${lastResearchSummary.addedFaqs ? ` · +${lastResearchSummary.addedFaqs} FAQs` : ''}${lastResearchSummary.chunksIndexed ? ` · ${lastResearchSummary.chunksIndexed} fragmentos para la IA` : ''}.</p></div>` : (syncedSource ? `<div class="synced-box"><strong>✓ Información de ${activeNet.short} aprendida por la IA (${syncedSource.chunks.length} fragmentos · ${dateLabel(syncedSource.updatedAt)})</strong><p>${escapeHtml((syncedSource.chunks[0] || '').slice(0, 220))}${(syncedSource.chunks[0] || '').length > 220 ? '…' : ''}</p></div>` : '')}
            ${!isWebsite && hasToken(cfg) ? `<div style="margin-bottom:12px"><button type="button" class="btn btn-primary" data-action="research-social-api" data-id="${activeNet.key}">✨ Investigar desde ${activeNet.short} conectado y autocompletar</button></div>` : `<div class="notice" style="margin-bottom:12px"><strong>${isWebsite ? 'Lectura multipágina automática' : 'Autocompletado inteligente'}</strong>${isWebsite ? 'Ingresá tu dominio (ej. <code>https://tunegocio.com</code>) y tocá <strong>✨ Investigar y completar</strong>. También podés usar el código del Paso 2 para que el widget lea la página directamente en el navegador.' : 'Pegá tu enlace abajo (ej. <code>instagram.com/tunegocio</code>, <code>linktr.ee/tunegocio</code>, <code>wa.me/...</code> o tu web) y tocá <strong>✨ Investigar y completar</strong>. Si Instagram/Facebook bloquea lectura sin sesión, pegá tu bio abajo o conectá tu token en el Paso 2.'}</div>`}
            <form id="social-sync-form" data-channel="${isWebsite ? '' : activeNet.key}">
              <div class="field">
                <label for="social-profile-url">${isWebsite ? 'URL de tu página web' : 'Link de tu red social, @usuario, Linktree o web'}</label>
                <div class="copy-row">
                  <input id="social-profile-url" name="profileUrl" type="text" value="${escapeHtml(cfg.profileUrl || '')}" placeholder="${escapeHtml(activeNet.urlPlaceholder)}" />
                  <button type="button" class="btn btn-primary btn-sm" data-action="research-social-url" data-id="${isWebsite ? '' : activeNet.key}">✨ Investigar y completar</button>
                </div>
              </div>
              <div class="field">
                <label for="social-manual-text">O pegá acá texto de ${activeNet.short} (bio, servicios, precios, políticas)</label>
                <textarea id="social-manual-text" name="manualText" placeholder="${escapeHtml(activeNet.bioPlaceholder)}"></textarea>
              </div>
              <div class="inline-actions">
                <button class="btn btn-sm" type="submit">✨ Analizar texto y autocompletar</button>
                <button type="button" class="btn btn-sm" data-action="business-settings">Ver datos completados</button>
                ${syncedSource ? `<button type="button" class="btn btn-sm" data-action="delete-source" data-id="${escapeHtml(syncedSource.id)}">Borrar lectura</button>` : ''}
              </div>
            </form>
          </section>
          ${step2Html}
        </div>

        <aside>
          <section class="wizard-card">
            <div class="wizard-step-head">
              <span class="wizard-num">3</span>
              <div><h2>Probá tu bot ${isWebsite ? 'ahora' : `en ${activeNet.short}`}</h2><p>Escribí como si fueras un cliente para verificar qué responde la IA con la info que leyó.</p></div>
            </div>
            <form id="inline-social-sim" data-channel="${isWebsite ? 'whatsapp' : activeNet.key}">
              <div class="field"><label for="inline-sim-msg">Pregunta de prueba</label><textarea id="inline-sim-msg" name="message" required placeholder="Ej: Hola! Qué servicios ofrecen y qué horarios tienen?"></textarea></div>
              <button class="btn btn-primary btn-sm" type="submit" style="width:100%">Simular y ver en Bandeja →</button>
            </form>
          </section>
          <div class="side-note"><strong>Injerto web inteligente</strong><p>Cuando pegás <code>widget.js</code> en tu web, además de consultar tu Base de conocimiento, el bot puede leer la página exacta donde está parado el visitante para responder sobre ese servicio o producto.</p></div>
          <div class="side-note"><strong>Sin invenciones</strong><p>Si un dato todavía no está cargado en tus servicios, web o redes, la IA avisa claramente que no tiene ese dato confirmado y deriva al contacto de tu negocio.</p></div>
        </aside>
      </div>`;
  }

  function renderIntegrations() {
    const ch = state.business.channels || {};
    const hasTok = c => Boolean(c?.hasAccessToken || c?.accessToken);
    const waActive = Boolean(ch.whatsapp?.enabled && ch.whatsapp?.phoneNumberId && hasTok(ch.whatsapp));
    const igActive = Boolean(ch.instagram?.enabled && hasTok(ch.instagram));
    const msActive = Boolean(ch.messenger?.enabled && hasTok(ch.messenger));
    const integrations = [
      ['◉', 'WhatsApp Business', waActive ? 'Conectado vía Meta Cloud API. Responde mensajes y permite contestar desde tu Bandeja.' : 'Conectá tu número oficial de WhatsApp Cloud API para responder consultas del servicio 24/7.', waActive ? 'Activa' : 'Configurar', waActive, 'config-meta', 'Configurar', 'whatsapp'],
      ['◎', 'Instagram DM', igActive ? 'Conectado vía Meta Graph API. Responde mensajes directos de tu cuenta profesional.' : 'Respondé automáticamente mensajes directos de Instagram Profesional y derivá a humano.', igActive ? 'Activa' : 'Configurar', igActive, 'config-meta', 'Configurar', 'instagram'],
      ['◈', 'Facebook Messenger', msActive ? 'Conectado a tu Página de Facebook. Los chats llegan a tu Bandeja en vivo.' : 'Conectá tu Página de Facebook para responder consultas de clientes por Messenger.', msActive ? 'Activa' : 'Configurar', msActive, 'config-meta', 'Configurar', 'messenger'],
      ['⌂', 'Widget web pro', 'Chat incrustable con historial de sesión, sugerencias, burbuja proactiva, derivación a humano y CSAT.', 'Activa', true, 'widget-code', 'Copiar código', ''],
      ['▤', 'Base de datos (Supabase)', storageMode === 'supabase' ? 'Conectado a Supabase PostgreSQL vía REST seguro con RLS.' : 'Usando archivo local. Agregá SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY para producción en Vercel.', storageMode === 'supabase' ? 'Activa' : 'Configurable', storageMode === 'supabase', 'integration-info', 'Ver guía', '1'],
      ['✳', 'IA multi-proveedor', apiAiConfigured ? `Activo con ${aiLabel()}.` : 'Compatible con OpenRouter, Gemini u OpenAI desde .env / Vercel.', apiAiConfigured ? 'Activa' : 'Opcional', apiAiConfigured, 'integration-info', 'Ver requisitos', '2']
    ];
    return `${pageHead('Integraciones', 'Conectá WhatsApp Business, Instagram DM, Facebook Messenger y tu sitio web en un solo lugar.', `${actionButton('Simular mensaje social', 'simulate-social')}${actionButton('Abrir demo del widget ↗', 'open-demo', true)}`)}
      <div class="notice" style="margin-bottom:15px"><strong>Webhook unificado de Meta listo</strong>WhatsApp, Instagram y Messenger comparten el mismo webhook seguro en Nexo. Configurá tus tokens en cada tarjeta y pegá la URL + Verify Token en Meta Developers.</div>
      <div class="grid integration-grid">${integrations.map(i => `<article class="integration-card"><div class="integration-head"><div class="integration-brand">${i[0]}</div><div><strong>${i[1]}</strong><small>${i[3]}</small></div></div><p>${escapeHtml(i[2])}</p><div class="integration-card-foot"><span class="status-pill ${i[4] ? 'status-green' : 'status-muted'}">${i[3]}</span><button class="btn btn-sm ${i[5] === 'config-meta' || i[5] === 'widget-code' ? 'btn-primary' : ''}" data-action="${i[5]}" data-id="${escapeHtml(i[7])}">${i[6]}</button></div></article>`).join('')}</div>`;
  }

  function renderBilling() {
    const totalChunks = (state.knowledgeSources || []).reduce((sum, s) => sum + (s.chunks?.length || 0), 0);
    return `${pageHead('Plan y uso', 'Métricas de uso real de este espacio de trabajo.')}
      <div class="grid overview-grid"><section class="plan-card"><div class="eyebrow">ESPACIO PRIVADO</div><h2>Nexo Self-Hosted</h2><p>Tu cuenta y tus datos corren en tu propia instalación (${storageMode === 'supabase' ? 'Supabase + Vercel/Node' : 'servidor local'}).</p><button class="btn" data-action="billing-info">Ver estado comercial</button></section>
      <section class="panel"><div class="panel-head"><div><h2 class="panel-title">Uso del espacio</h2><div class="panel-subtitle">Contenido indexado para este negocio</div></div></div>
        <div class="usage-item"><div class="usage-label"><span>Conversaciones guardadas</span><strong>${state.conversations.length}</strong></div><div class="usage-track"><span style="width:${Math.min(state.conversations.length * 10, 100)}%"></span></div></div>
        <div class="usage-item"><div class="usage-label"><span>FAQs + fragmentos web/docs</span><strong>${state.faqs.length + totalChunks}</strong></div><div class="usage-track"><span style="width:${Math.min((state.faqs.length + totalChunks) * 5, 100)}%;background:#4fa587"></span></div></div>
        <p class="usage-foot">${apiAiConfigured ? `El consumo de tokens se gestiona en tu proveedor (${escapeHtml(aiLabel())}).` : 'No se consumen tokens externos hasta que cargues una clave de IA en .env.'}</p></section></div>`;
  }

  function openModal(title, description, body, options = {}) {
    modalRoot.innerHTML = `<div class="modal-backdrop" data-action="backdrop-close"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-head"><div><h2 id="modal-title">${title}</h2><p>${description}</p></div><button class="modal-close" data-action="close-modal" aria-label="Cerrar">×</button></div><div class="modal-body">${body}</div></section></div>`;
    modalRoot.querySelector('.modal').addEventListener('click', e => e.stopPropagation());
    const focus = modalRoot.querySelector('input:not([type=hidden]):not([type=file]),textarea,select');
    if (focus) setTimeout(() => focus.focus(), 30);
    if (options.submit) modalRoot.querySelector('form')?.addEventListener('submit', options.submit);
  }
  function closeModal() { modalRoot.innerHTML = ''; }

  function field(label, name, value = '', type = 'text', placeholder = '', required = false) {
    return `<div class="field"><label for="field-${name}">${label}</label><input id="field-${name}" name="${name}" type="${type}" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" ${required ? 'required' : ''} /></div>`;
  }

  function openBusinessSettings() {
    const b = state.business;
    openModal('Datos del negocio', 'Pegá el link de tu red social o web para autocompletar, o editá los campos manualmente.', `<div class="notice" style="margin-bottom:12px;background:#f3faf5;border-color:#cfe8d7;color:#1f5e43"><strong>✨ Autocompletar desde tu red social o web</strong><div class="copy-row" style="margin-top:7px"><input id="modal-research-url" type="text" placeholder="Ej: https://instagram.com/tunegocio, linktr.ee/..., wa.me/..." /><button type="button" class="btn btn-primary btn-sm" data-action="modal-research">Investigar</button></div></div><form id="business-form"><div class="field-grid">${field('Nombre del negocio', 'name', b.name, 'text', '', true)}${field('Rubro', 'industry', b.industry)}${field('Nombre del asistente', 'assistantName', b.assistantName, 'text', '', true)}${field('Teléfono o WhatsApp', 'phone', b.phone, 'tel')}</div><div class="field"><label for="field-about">Descripción</label><textarea id="field-about" name="about">${escapeHtml(b.about)}</textarea></div><div class="field-grid">${field('Dirección', 'address', b.address)}${field('Horario', 'hours', b.hours)}</div><div class="field"><label for="field-payments">Medios de pago</label><textarea id="field-payments" name="payments">${escapeHtml(b.payments)}</textarea></div><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">Guardar cambios</button></div></form>`, {
      submit: e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const name = String(fd.get('name') || '').trim();
        if (!name) { showToast('Ingresá el nombre del negocio.'); return; }
        for (const k of ['name', 'industry', 'assistantName', 'phone', 'about', 'address', 'hours', 'payments']) {
          state.business[k] = String(fd.get(k) || '').trim();
        }
        if (!state.business.assistantName) state.business.assistantName = 'Asistente';
        save(); closeModal(); render(); showToast('Datos del negocio guardados.');
      }
    });
  }

  function openFaqForm(faq = null) {
    openModal(faq ? 'Editar respuesta' : 'Agregar respuesta', 'Usá información confirmada por el negocio.', `<form id="faq-form"><div class="field"><label for="field-question">Pregunta frecuente</label><input id="field-question" name="question" required value="${escapeHtml(faq?.question || '')}" placeholder="¿Cómo puedo reservar?" /></div><div class="field"><label for="field-answer">Respuesta</label><textarea id="field-answer" name="answer" required placeholder="Escribí la respuesta exacta que puede dar el asistente.">${escapeHtml(faq?.answer || '')}</textarea></div><div class="field"><label for="field-category">Categoría</label><input id="field-category" name="category" value="${escapeHtml(faq?.category || 'General')}" /></div><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">Guardar respuesta</button></div></form>`, {
      submit: e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const item = { id: faq?.id || `f${Date.now()}`, question: String(fd.get('question')).trim(), answer: String(fd.get('answer')).trim(), category: String(fd.get('category') || 'General').trim() };
        if (faq) state.faqs = state.faqs.map(x => x.id === faq.id ? item : x);
        else state.faqs.unshift(item);
        save(); closeModal(); render(); showToast(faq ? 'Respuesta actualizada.' : 'Respuesta guardada.');
      }
    });
  }

  function openImportUrlModal() {
    openModal('Importar página web', 'Nexo leerá el texto público de la página y lo dividirá en fragmentos buscables.', `<form id="import-url-form">${field('URL de la página', 'url', '', 'url', 'https://tunegocio.com/preguntas', true)}${field('Título (opcional)', 'title', '', 'text', 'Ej: Políticas de envío')}<div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">Importar sitio</button></div></form>`, {
      submit: async e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const btn = e.target.querySelector('[type=submit]');
        btn.disabled = true; btn.textContent = 'Importando…';
        try {
          const data = await apiRequest('/api/knowledge/url', {
            method: 'POST',
            body: JSON.stringify({ url: String(fd.get('url') || '').trim(), title: String(fd.get('title') || '').trim() })
          });
          state = data.workspace;
          closeModal(); render();
          showToast(`Sitio importado (${data.source.chunks.length} fragmentos indexados).`);
        } catch (error) {
          btn.disabled = false; btn.textContent = 'Importar sitio';
          showToast(error.message || 'No se pudo importar la URL.');
        }
      }
    });
  }

  function openImportDocModal() {
    openModal('Subir documento o texto', 'Cargá un archivo de texto (.txt, .md, .csv, .json) o pegá políticas, catálogos y manuales.', `<form id="import-doc-form"><div class="file-upload-box"><span>Cargar archivo local (.txt, .md, .csv, .json)</span><input type="file" id="doc-file-input" accept=".txt,.md,.csv,.json,text/*" /></div>${field('Título del documento', 'title', '', 'text', 'Ej: Catálogo 2026 / Políticas', true)}<div class="field"><label for="field-content">Contenido</label><textarea id="field-content" name="content" required style="min-height:140px" placeholder="Pegá acá el texto que querés que el asistente aprenda…"></textarea></div><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">Indexar documento</button></div></form>`, {
      submit: async e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const btn = e.target.querySelector('[type=submit]');
        btn.disabled = true; btn.textContent = 'Indexando…';
        try {
          const data = await apiRequest('/api/knowledge/document', {
            method: 'POST',
            body: JSON.stringify({ title: String(fd.get('title') || '').trim(), content: String(fd.get('content') || '').trim() })
          });
          state = data.workspace;
          closeModal(); render();
          showToast(`Documento indexado (${data.source.chunks.length} fragmentos).`);
        } catch (error) {
          btn.disabled = false; btn.textContent = 'Indexar documento';
          showToast(error.message || 'No se pudo indexar el documento.');
        }
      }
    });

    const fileInput = modalRoot.querySelector('#doc-file-input');
    fileInput?.addEventListener('change', async e => {
      const file = e.target.files?.[0];
      if (!file) return;
      const text = await file.text();
      const titleEl = modalRoot.querySelector('#field-title');
      const contentEl = modalRoot.querySelector('#field-content');
      if (titleEl && !titleEl.value.trim()) titleEl.value = file.name.replace(/\.[^.]+$/, '');
      if (contentEl) contentEl.value = text.slice(0, 120000);
    });
  }

  function openServiceForm(service = null) {
    openModal(service ? 'Editar servicio' : 'Agregar servicio', 'Cargá el nombre, el precio vigente y la duración estimada.', `<form id="service-form"><div class="field-grid">${field('Nombre', 'name', service?.name || '', 'text', '', true)}${field('Precio (ARS)', 'price', service?.price || '', 'number')}</div><div class="field"><label for="field-description">Descripción</label><textarea id="field-description" name="description" required>${escapeHtml(service?.description || '')}</textarea></div>${field('Duración en minutos', 'duration', service?.duration || 60, 'number')}<label class="toggle-row"><span><strong>Mostrar en la lista de servicios</strong><small>Visible para el asistente y el widget web.</small></span><span class="toggle"><input name="active" type="checkbox" ${service?.active === false ? '' : 'checked'} /><span></span></span></label><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">Guardar servicio</button></div></form>`, {
      submit: e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const item = { id: service?.id || `s${Date.now()}`, name: String(fd.get('name')).trim(), price: Number(fd.get('price') || 0), description: String(fd.get('description')).trim(), duration: Number(fd.get('duration') || 0), active: fd.has('active') };
        if (!item.name) { showToast('Ingresá el nombre del servicio.'); return; }
        if (service) state.services = state.services.map(x => x.id === service.id ? item : x);
        else state.services.unshift(item);
        save(); closeModal(); render(); showToast(service ? 'Servicio actualizado.' : 'Servicio agregado.');
      }
    });
  }

  function openLeadForm(lead = null, nameHint = '') {
    openModal(lead ? 'Datos del contacto' : 'Agregar cliente potencial', leadFromChat ? 'Registrá manualmente los datos para continuar la conversación.' : 'El contacto se guarda en el servidor de este espacio.', `<form id="lead-form">${field('Nombre', 'name', lead?.name || nameHint, 'text', 'Nombre y apellido', true)}<div class="field-grid">${field('Teléfono', 'phone', lead?.phone || '', 'tel', '+54 9…')}${field('Correo', 'email', lead?.email || '', 'email', 'nombre@correo.com')}</div><div class="field"><label for="field-need">¿Qué necesita?</label><textarea id="field-need" name="need">${escapeHtml(lead?.need || '')}</textarea></div><div class="field"><label for="field-status">Estado</label><select id="field-status" name="status">${['Nuevo', 'Contactado', 'Calificado', 'Cerrado'].map(x => `<option ${x === (lead?.status || 'Nuevo') ? 'selected' : ''}>${x}</option>`).join('')}</select></div><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">${lead ? 'Guardar' : 'Agregar contacto'}</button></div></form>`, {
      submit: e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const item = { id: lead?.id || `l${Date.now()}`, name: String(fd.get('name')).trim(), phone: String(fd.get('phone')).trim(), email: String(fd.get('email')).trim(), need: String(fd.get('need')).trim(), status: String(fd.get('status')), source: lead?.source || (leadFromChat ? 'Prueba de chat local' : 'Carga manual'), createdAt: lead?.createdAt || new Date().toISOString() };
        if (!item.name) { showToast('Ingresá el nombre del contacto.'); return; }
        if (lead) state.leads = state.leads.map(x => x.id === lead.id ? item : x);
        else state.leads.unshift(item);
        leadFromChat = false;
        save(); closeModal(); render(); showToast(lead ? 'Contacto actualizado.' : 'Contacto agregado.');
      }
    });
  }

  function openOnboarding() { onboardingStep = 1; renderOnboardingStep(); }
  function renderOnboardingStep() {
    const b = state.business;
    const steps = `<div class="onboarding-steps"><span class="step-dot done">1</span><span class="step-line"></span><span class="step-dot ${onboardingStep === 2 ? 'done' : ''}">2</span><span class="step-line"></span><span class="step-dot ${state.onboardingComplete ? 'done' : ''}">✓</span></div>`;
    if (onboardingStep === 1) {
      openModal('Empecemos por tu negocio', 'Pegá el link de tu red social para autocompletar o cargá tus datos.', `${steps}<div class="notice" style="margin-bottom:12px;background:#f3faf5;border-color:#cfe8d7;color:#1f5e43"><strong>✨ Completá todo en 1 clic desde tu red social o web</strong><div class="copy-row" style="margin-top:7px"><input id="modal-research-url" type="text" placeholder="Ej: instagram.com/tunegocio, linktr.ee/..., tunegocio.com" /><button type="button" class="btn btn-primary btn-sm" data-action="onboarding-research">Investigar</button></div></div><form id="onboarding-form">${field('Nombre del negocio', 'name', b.name, 'text', '', true)}${field('Rubro', 'industry', b.industry)}<div class="field"><label for="field-about">¿A qué se dedica?</label><textarea id="field-about" name="about">${escapeHtml(b.about)}</textarea></div><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Ahora no</button><button class="btn btn-primary" type="submit">Siguiente →</button></div></form>`, {
        submit: e => {
          e.preventDefault();
          const fd = new FormData(e.target);
          for (const k of ['name', 'industry', 'about']) state.business[k] = String(fd.get(k) || '').trim();
          save(); onboardingStep = 2; renderOnboardingStep();
        }
      });
    } else {
      openModal('Datos útiles para tus clientes', 'El asistente solo comunicará lo que cargues acá.', `${steps}<form id="onboarding-form">${field('Dirección', 'address', b.address)}${field('Horario de atención', 'hours', b.hours)}${field('Teléfono o WhatsApp', 'phone', b.phone, 'tel')}<div class="field"><label for="field-greeting">Saludo inicial</label><textarea id="field-greeting" name="greeting">${escapeHtml(b.greeting)}</textarea></div><div class="modal-actions"><button class="btn" type="button" data-action="onboarding-back">← Atrás</button><button class="btn btn-primary" type="submit">Guardar configuración</button></div></form>`, {
        submit: e => {
          e.preventDefault();
          const fd = new FormData(e.target);
          for (const k of ['address', 'hours', 'phone', 'greeting']) state.business[k] = String(fd.get(k) || '').trim();
          state.onboardingComplete = true;
          save(); closeModal(); render(); showToast('Configuración inicial guardada.');
        }
      });
    }
  }

  function integrationInfo(index) {
    const info = [
      ['Widget web pro', 'Pegá el script en tu sitio. Incluye historial persistente, sugerencias clicables, burbuja proactiva, derivación a humano y calificación CSAT.'],
      ['Supabase (PostgreSQL)', '1) Ejecutá el archivo supabase/schema.sql en el SQL Editor de tu proyecto Supabase. 2) Agregá SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY en .env (o en Vercel) y reiniciá Nexo.'],
      ['IA multi-proveedor', 'En .env (o en Vercel) podés configurar OPENAI_API_KEY, GEMINI_API_KEY, o cualquier proveedor compatible con OpenAI (Groq, OpenRouter, Ollama) usando AI_BASE_URL + AI_API_KEY + AI_MODEL.'],
      ['Importador web y documentos', 'Desde Base de conocimiento podés importar URLs públicas o subir archivos de texto/Markdown/CSV para alimentar al asistente con Mini-RAG.'],
      ['WhatsApp Business', 'Requiere una cuenta de Meta Business, un número verificado, credenciales de Cloud API y un webhook HTTPS público.'],
      ['Google Calendar', 'Requiere un proyecto de Google Cloud, OAuth 2.0 y permisos de calendario para consultar disponibilidad real.']
    ][index];
    if (!info) return;
    openModal(info[0], 'Guía de configuración', `<div class="notice"><strong>Cómo configurarlo</strong>${escapeHtml(info[1])}</div><div class="modal-actions"><button class="btn btn-primary" type="button" data-action="close-modal">Entendido</button></div>`);
  }

  function openMetaChannelModal(channelKey) {
    if (!state.business.channels) state.business.channels = {};
    const ch = state.business.channels;
    const current = ch[channelKey] || {};
    const meta = {
      whatsapp: { title: 'WhatsApp Business (Meta Cloud API)', idField: 'phoneNumberId', idLabel: 'Phone Number ID', idPlaceholder: 'Ej: 123456789012345', tokenLabel: 'Permanent Access Token (WhatsApp)', guide: 'En developers.facebook.com → tu App → WhatsApp → Configuration, pegá la URL del Webhook y el Verify Token, y suscribite al campo «messages».' },
      instagram: { title: 'Instagram DM (Meta API)', idField: 'accountId', idLabel: 'Instagram Business Account ID (opcional)', idPlaceholder: 'Ej: 17841400000000000 (o vacío para usar me)', tokenLabel: 'Page / Instagram Access Token', guide: 'Vinculá tu cuenta de Instagram Profesional a una Página de Facebook. En Meta Developers → Webhooks → Instagram, pegá esta URL + Verify Token y suscribite a «messages».' },
      messenger: { title: 'Facebook Messenger (Meta API)', idField: 'pageId', idLabel: 'Facebook Page ID (opcional)', idPlaceholder: 'Ej: 109876543210987 (o vacío para usar me)', tokenLabel: 'Page Access Token', guide: 'En Meta Developers → Messenger → Settings → Webhooks, pegá esta URL + Verify Token, conectá tu Página y suscribite a «messages».' }
    }[channelKey];
    if (!meta) return;

    const webhookUrl = `${location.origin}/api/webhooks/meta/${state.publicId}`;
    const verifyToken = ch.metaVerifyToken || '';

    openModal(meta.title, 'Conectá este canal con tu Webhook de Meta.', `<form id="meta-channel-form">
      <div class="field"><label>URL del Webhook (Callback URL en Meta)</label><div style="display:flex;gap:6px"><input readonly value="${escapeHtml(webhookUrl)}" /><button type="button" class="btn btn-sm" data-action="copy-text" data-text="${escapeHtml(webhookUrl)}">Copiar</button></div></div>
      <div class="field"><label>Token de verificación (Verify Token en Meta)</label><div style="display:flex;gap:6px"><input name="metaVerifyToken" value="${escapeHtml(verifyToken)}" required /><button type="button" class="btn btn-sm" data-action="copy-text" data-text="${escapeHtml(verifyToken)}">Copiar</button></div></div>
      ${field(meta.idLabel, meta.idField, current[meta.idField] || '', 'text', meta.idPlaceholder, channelKey === 'whatsapp')}
      ${field(meta.tokenLabel, 'accessToken', current.accessToken || '', 'password', 'EAAG...')}
      ${field('Meta App Secret (opcional, valida firma HMAC-SHA256)', 'metaAppSecret', ch.metaAppSecret || '', 'password', 'Tu App Secret de Meta')}
      <label class="toggle-row"><span><strong>Activar bot en ${escapeHtml(meta.title.split(' ')[0])}</strong><small>Responde automáticamente consultas del servicio y envía tus respuestas humanas desde la Bandeja.</small></span><span class="toggle"><input name="enabled" type="checkbox" ${current.enabled ? 'checked' : ''} /><span></span></span></label>
      <div class="notice" style="margin-top:8px"><strong>Cómo conectarlo en Meta Developers</strong>${escapeHtml(meta.guide)}</div>
      <div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">Guardar canal</button></div>
    </form>`, {
      submit: e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        state.business.channels = {
          ...(state.business.channels || {}),
          metaVerifyToken: String(fd.get('metaVerifyToken') || '').trim(),
          metaAppSecret: String(fd.get('metaAppSecret') || '').trim(),
          [channelKey]: {
            ...(state.business.channels?.[channelKey] || {}),
            enabled: fd.has('enabled'),
            [meta.idField]: String(fd.get(meta.idField) || '').trim(),
            accessToken: String(fd.get('accessToken') || '').trim()
          }
        };
        save(); closeModal(); render(); showToast(`Configuración de ${meta.title.split(' ')[0]} guardada.`);
      }
    });
  }

  function openSimulateSocialModal() {
    openModal('Simular mensaje de red social', 'Probá cómo Nexo responde y organiza mensajes de WhatsApp, Instagram o Messenger antes de publicar tu app en Meta.', `<form id="sim-social-form">
      <div class="field"><label for="sim-channel">Red social</label><select id="sim-channel" name="channelKey"><option value="whatsapp">WhatsApp</option><option value="instagram">Instagram DM</option><option value="messenger">Facebook Messenger</option></select></div>
      ${field('Nombre del cliente', 'senderName', 'Sofía Cliente', 'text', 'Nombre visible en Bandeja')}
      <div class="field"><label for="sim-message">Mensaje entrante</label><textarea id="sim-message" name="message" required placeholder="Hola! Quería consultar los precios y horarios…"></textarea></div>
      <div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Cancelar</button><button class="btn btn-primary" type="submit">Enviar simulación</button></div>
    </form>`, {
      submit: async e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const btn = e.target.querySelector('[type=submit]');
        btn.disabled = true; btn.textContent = 'Simulando…';
        try {
          const data = await apiRequest('/api/channels/test', {
            method: 'POST',
            body: JSON.stringify({
              channelKey: String(fd.get('channelKey') || 'whatsapp'),
              senderName: String(fd.get('senderName') || '').trim(),
              message: String(fd.get('message') || '').trim()
            })
          });
          state = data.workspace;
          closeModal();
          setView('inbox');
          showToast('Mensaje simulado recibido y respondido en tu Bandeja.');
        } catch (error) {
          btn.disabled = false; btn.textContent = 'Enviar simulación';
          showToast(error.message || 'No se pudo simular el mensaje.');
        }
      }
    });
  }

  function showWidgetCode() {
    const snippet = `<script src="${location.origin}/widget.js" data-business="${state.publicId}" defer></script>`;
    openModal('Instalá el asistente', 'Pegá este código antes de cerrar &lt;/body&gt; en tu sitio web.', `<div class="embed-preview" id="widget-snippet">${escapeHtml(snippet)}</div><div class="notice" style="margin-top:12px"><strong>Vista previa rápida</strong>También podés abrir la página de prueba real en <code>${escapeHtml(location.origin)}/demo/${escapeHtml(state.publicId)}</code>.</div><div class="modal-actions"><button class="btn" type="button" data-action="open-demo">Abrir demo ↗</button><button class="btn btn-primary" type="button" data-action="copy-widget">Copiar código</button></div>`);
  }

  async function copyWidgetCode() {
    const snippet = `<script src="${location.origin}/widget.js" data-business="${state.publicId}" defer></script>`;
    try { await navigator.clipboard.writeText(snippet); showToast('Código copiado.'); }
    catch { showToast('Seleccioná y copiá el código del cuadro.'); }
  }

  function exportLeadsCsv() {
    if (!state.leads.length) { showToast('No hay clientes potenciales para exportar.'); return; }
    const esc = v => `"${String(v || '').replace(/"/g, '""')}"`;
    const header = ['Nombre', 'Email', 'Teléfono', 'Necesidad', 'Origen', 'Estado', 'Fecha'].map(esc).join(',');
    const lines = state.leads.map(l => [l.name, l.email, l.phone, l.need, l.source, l.status, l.createdAt].map(esc).join(','));
    const csv = '\uFEFF' + [header, ...lines].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `clientes-${state.business.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'nexo'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Archivo CSV descargado.');
  }

  async function deleteSource(id) {
    const src = (state.knowledgeSources || []).find(s => s.id === id);
    if (!src || !confirm(`¿Eliminar la fuente «${src.title}»?`)) return;
    try {
      const data = await apiRequest(`/api/knowledge/${encodeURIComponent(id)}`, { method: 'DELETE' });
      state = data.workspace;
      render();
      showToast('Fuente eliminada.');
    } catch (error) {
      showToast(error.message || 'No se pudo eliminar la fuente.');
    }
  }

  function handleAction(action, target) {
    const id = target.dataset.id;
    if (action === 'go-assistant') setView('assistant');
    else if (action === 'go-knowledge') setView('knowledge');
    else if (action === 'go-social') setView('social');
    else if (action === 'select-social') { selectedSocialChannel = id; lastResearchSummary = null; render(); }
    else if (action === 'verify-social') verifySocialChannel(id, target);
    else if (action === 'research-social-api') researchSocialLink({ channelKey: id, button: target });
    else if (action === 'research-social-url') researchSocialLink({ channelKey: id, button: target });
    else if (action === 'modal-research') researchFromModal(target, 'business');
    else if (action === 'onboarding-research') researchFromModal(target, 'onboarding');
    else if (action === 'sync-social-api') researchSocialLink({ channelKey: id, button: target });
    else if (action === 'sync-social-url') researchSocialLink({ channelKey: id, button: target });
    else if (action === 'test-ai') testAiFromPanel(target);
    else if (action === 'open-demo') window.open(`/demo/${encodeURIComponent(state.publicId)}`, '_blank', 'noopener');
    else if (action === 'open-conversation') { state.selectedConversation = id; setView('inbox'); }
    else if (action === 'business-settings') openBusinessSettings();
    else if (action === 'new-faq') openFaqForm();
    else if (action === 'import-url') openImportUrlModal();
    else if (action === 'import-doc') openImportDocModal();
    else if (action === 'delete-source') deleteSource(id);
    else if (action === 'edit-faq') openFaqForm(state.faqs.find(x => x.id === id));
    else if (action === 'delete-faq') {
      const f = state.faqs.find(x => x.id === id);
      if (f && confirm(`¿Eliminar la pregunta «${f.question}»?`)) {
        state.faqs = state.faqs.filter(x => x.id !== id);
        save(); render(); showToast('Respuesta eliminada.');
      }
    }
    else if (action === 'new-service') openServiceForm();
    else if (action === 'edit-service') openServiceForm(state.services.find(x => x.id === id));
    else if (action === 'new-lead') { leadFromChat = state.currentView === 'assistant'; openLeadForm(); }
    else if (action === 'export-leads') exportLeadsCsv();
    else if (action === 'lead-details') { leadFromChat = false; openLeadForm(state.leads.find(x => x.id === id)); }
    else if (action === 'create-lead-from-thread') { const c = state.conversations.find(x => x.id === id); leadFromChat = false; openLeadForm(null, c?.name || ''); }
    else if (action === 'select-conversation') { state.selectedConversation = id; render(); }
    else if (action === 'toggle-bot-pause') {
      const c = state.conversations.find(x => x.id === id);
      if (c) {
        c.botPaused = !c.botPaused;
        if (!c.botPaused) c.needsHuman = false;
        save(); render();
        showToast(c.botPaused ? 'Bot pausado para esta conversación.' : 'Bot reanudado para esta conversación.');
      }
    }
    else if (action === 'mark-resolved') {
      const c = state.conversations.find(x => x.id === id);
      if (c) {
        c.status = c.status === 'Resuelta' ? 'Abierta' : 'Resuelta';
        if (c.status === 'Resuelta') c.needsHuman = false;
        save(); render();
        showToast(c.status === 'Resuelta' ? 'Conversación resuelta.' : 'Conversación reabierta.');
      }
    }
    else if (action === 'insert-quick-reply') {
      const input = root.querySelector('#reply-form input[name=reply]');
      if (input) { input.value = target.dataset.text || ''; input.focus(); }
    }
    else if (action === 'onboarding') openOnboarding();
    else if (action === 'onboarding-back') { onboardingStep = 1; renderOnboardingStep(); }
    else if (action === 'close-modal') closeModal();
    else if (action === 'backdrop-close' && target.classList.contains('modal-backdrop')) closeModal();
    else if (action === 'integration-info') integrationInfo(Number(id));
    else if (action === 'config-meta') { selectedSocialChannel = id; setView('social'); }
    else if (action === 'simulate-social') openSimulateSocialModal();
    else if (action === 'copy-text') {
      navigator.clipboard?.writeText(target.dataset.text || '').then(() => showToast('Copiado al portapapeles.')).catch(() => showToast('Seleccioná y copiá el texto.'));
    }
    else if (action === 'widget-code') showWidgetCode();
    else if (action === 'copy-widget') copyWidgetCode();
    else if (action === 'auth-toggle') { authMode = authMode === 'login' ? 'register' : 'login'; renderAuth(); }
    else if (action === 'logout') logout();
    else if (action === 'billing-info') openModal('Estado comercial', 'Tu espacio funciona de forma independiente con cuentas aisladas por negocio.', `<div class="context-block"><strong>Incluido ahora</strong><span>Multi-negocio, Supabase/local, Mini-RAG de URLs/documentos, IA multi-proveedor, derivación a humano, notas internas y CSAT.</span></div><div class="modal-actions"><button class="btn btn-primary" type="button" data-action="close-modal">Cerrar</button></div>`);
    else if (action === 'suggestion') { const input = root.querySelector('#chat-form input[name=message]'); if (input) { sendSandboxMessage(target.dataset.text); } }
    else if (action === 'clear-chat') { state.sandboxMessages = []; state.conversations = state.conversations.filter(c => c.id !== 'sandbox'); state.selectedConversation = state.conversations[0]?.id || ''; save(); render(); showToast('Conversación de prueba limpiada.'); }
    else if (action === 'help') openModal('Sobre Nexo', 'Asistente web completo para negocios.', `<p style="font-size:11px;line-height:1.7;color:#62756a;margin:3px 0 12px">Cargá servicios, FAQs, URLs y documentos; probá el widget real desde /demo; respondé desde la Bandeja en vivo pausando el bot cuando lo necesites y conectá Supabase cuando publiques en Vercel.</p><div class="modal-actions"><button class="btn" type="button" data-action="open-demo">Probar widget ↗</button><button class="btn btn-primary" type="button" data-action="close-modal">Entendido</button></div>`);
    else if (action === 'profile') openModal('Tu cuenta', `${escapeHtml(currentUser.name)} · ${escapeHtml(currentUser.email)}`, `<div class="notice"><strong>Espacio: ${escapeHtml(state.business.name)}</strong>Almacenamiento: ${storageMode === 'supabase' ? 'Supabase (PostgreSQL)' : 'Archivo local'} · IA: ${escapeHtml(aiLabel())}</div><div class="modal-actions"><button class="btn" type="button" data-action="close-modal">Seguir trabajando</button><button class="btn btn-primary" type="button" data-action="logout">Cerrar sesión</button></div>`);
    else if (action === 'notifications') {
      const pending = state.conversations.filter(c => c.needsHuman && c.status !== 'Resuelta');
      if (pending.length) { state.selectedConversation = pending[0].id; setView('inbox'); showToast(`${pending.length} conversación(es) esperando atención humana.`); }
      else showToast('No tenés alertas pendientes de derivación.');
    }
  }

  async function verifySocialChannel(channelKey, button) {
    const form = root.querySelector('#social-connect-form');
    const fd = form ? new FormData(form) : null;
    const payload = { channelKey };
    if (fd) {
      if (fd.has('phoneNumberId')) payload.phoneNumberId = String(fd.get('phoneNumberId') || '').trim();
      if (fd.has('accountId')) payload.accountId = String(fd.get('accountId') || '').trim();
      if (fd.has('pageId')) payload.pageId = String(fd.get('pageId') || '').trim();
      if (fd.has('accessToken')) payload.accessToken = String(fd.get('accessToken') || '').trim();
    }
    const prev = button?.textContent;
    if (button) { button.disabled = true; button.textContent = 'Probando…'; }
    try {
      const data = await apiRequest('/api/channels/verify', { method: 'POST', body: JSON.stringify(payload) });
      state = data.workspace;
      render();
      showToast(`✓ Conectado correctamente con ${data.accountName} (${data.detail}).`);
    } catch (error) {
      showToast(error.message || 'No se pudo verificar la conexión con Meta.');
    } finally {
      if (button) { button.disabled = false; button.textContent = prev || '✓ Probar conexión'; }
    }
  }

  function formatResearchToast(summary) {
    const parts = [];
    if (summary?.filledFields?.length) parts.push(`Completados: ${summary.filledFields.join(', ')}`);
    if (summary?.addedServices) parts.push(`+${summary.addedServices} servicio(s)`);
    if (summary?.addedFaqs) parts.push(`+${summary.addedFaqs} FAQ(s)`);
    if (!parts.length && summary?.chunksIndexed) parts.push(`${summary.chunksIndexed} fragmentos guardados para la IA`);
    return parts.length ? `✨ ${parts.join(' · ')}` : '✨ Enlace investigado y guardado.';
  }

  async function researchSocialLink({ channelKey = '', url, manualText = '', button = null, onDone = null } = {}) {
    const form = root.querySelector('#social-sync-form');
    const targetUrl = url !== undefined ? url : String(form?.elements?.profileUrl?.value || '').trim();
    const prev = button?.textContent;
    if (button) { button.disabled = true; button.textContent = 'Investigando…'; }
    try {
      await saveChain;
      const data = await apiRequest('/api/channels/research', {
        method: 'POST',
        body: JSON.stringify({ channelKey, url: targetUrl, manualText, overwriteExisting: false })
      });
      state = data.workspace;
      lastResearchSummary = data.summary || null;
      if (onDone) onDone(data);
      else render();
      showToast(formatResearchToast(data.summary));
    } catch (error) {
      showToast(error.message || 'No se pudo investigar ese enlace.');
    } finally {
      if (button) { button.disabled = false; button.textContent = prev || '✨ Investigar'; }
    }
  }

  async function researchFromModal(button, modalType) {
    const input = modalRoot.querySelector('#modal-research-url');
    const url = String(input?.value || '').trim();
    if (!url) { showToast('Pegá el enlace de tu red social o web.'); input?.focus(); return; }
    await researchSocialLink({
      url,
      button,
      onDone: () => {
        render();
        if (modalType === 'business') openBusinessSettings();
        else renderOnboardingStep();
      }
    });
  }

  async function syncSocialChannel(channelKey, mode, button, extra = {}) {
    const form = root.querySelector('#social-sync-form');
    const profileUrl = extra.profileUrl !== undefined ? extra.profileUrl : String(form?.elements?.profileUrl?.value || '').trim();
    const manualText = extra.manualText !== undefined ? extra.manualText : (mode === 'manual' ? String(form?.elements?.manualText?.value || '').trim() : '');
    const prev = button?.textContent;
    if (button) { button.disabled = true; button.textContent = 'Leyendo…'; }
    try {
      await saveChain;
      const data = await apiRequest('/api/channels/sync', {
        method: 'POST',
        body: JSON.stringify({ channelKey, mode, profileUrl, manualText, fillBusinessFields: true })
      });
      state = data.workspace;
      render();
      const extraMsg = data.filledFields?.length ? ` · Completó: ${data.filledFields.join(', ')}` : '';
      showToast(`✓ Información leída (${data.source.chunks.length} fragmentos para la IA${extraMsg}).`);
    } catch (error) {
      showToast(error.message || 'No se pudo leer la información de la red social.');
    } finally {
      if (button) { button.disabled = false; button.textContent = prev || 'Leer'; }
    }
  }

  async function testAiFromPanel(button) {
    if (button) { button.disabled = true; button.textContent = 'Probando IA…'; }
    try {
      const data = await apiRequest('/api/ai/test', { method: 'POST', body: '{}' });
      showToast(`IA conectada correctamente: ${data.provider} (${data.model}).`);
    } catch (error) {
      showToast(error.message || 'No se pudo conectar con la IA.');
    } finally {
      if (button) { button.disabled = false; button.textContent = 'Probar conexión IA'; }
    }
  }

  async function sendSandboxMessage(raw) {
    const message = String(raw || '').trim();
    if (!message || sendingSandbox) return;
    sendingSandbox = true;
    const input = root.querySelector('#chat-form input[name=message]');
    const button = root.querySelector('#chat-form button[type=submit]');
    if (input) { input.value = ''; input.disabled = true; }
    if (button) { button.disabled = true; button.textContent = 'Enviando…'; }
    try {
      await saveChain;
      const data = await apiRequest('/api/chat', { method: 'POST', body: JSON.stringify({ message }) });
      state = data.workspace;
      render();
      const box = document.querySelector('#sandbox-messages');
      if (box) box.scrollTop = box.scrollHeight;
    } catch (error) {
      if (input) input.disabled = false;
      if (button) { button.disabled = false; button.textContent = 'Enviar ↗'; }
      showToast(error.message || 'No se pudo enviar la consulta.');
    } finally {
      sendingSandbox = false;
    }
  }

  async function sendHumanReply(form) {
    const id = form.dataset.id;
    const input = form.elements.reply;
    const button = form.querySelector('button[type=submit]');
    const text = input.value.trim();
    if (!text) return;
    const conv = state.conversations.find(c => c.id === id);
    if (!conv) return;
    input.disabled = true;
    if (button) button.disabled = true;
    try {
      await saveChain;
      const data = await apiRequest(`/api/conversations/${encodeURIComponent(id)}/reply`, {
        method: 'POST',
        body: JSON.stringify({ text })
      });
      state = data.workspace;
      render();
      if (data.delivered === false && data.deliveryError) {
        showToast(`Guardado en Bandeja, pero ${conv.channel} devolvió error: ${data.deliveryError}`);
      } else {
        showToast(`Respuesta enviada a ${conv.channel || 'el visitante'} (bot pausado).`);
      }
    } catch (error) {
      input.disabled = false;
      if (button) button.disabled = false;
      showToast(error.message || 'No se pudo enviar la respuesta.');
    }
  }

  function saveInternalNote(form) {
    const id = form.dataset.id;
    const conv = state.conversations.find(c => c.id === id);
    if (!conv) return;
    conv.notes = String(form.elements.notes.value || '').trim();
    save();
    showToast('Nota interna guardada.');
  }

  document.addEventListener('click', e => {
    const view = e.target.closest('[data-view]');
    if (view) { setView(view.dataset.view); return; }
    const action = e.target.closest('[data-action]');
    if (action) handleAction(action.dataset.action, action);
  });

  document.addEventListener('submit', e => {
    if (e.target.id === 'auth-form') { e.preventDefault(); submitAuth(e.target); }
    else if (e.target.id === 'chat-form') { e.preventDefault(); sendSandboxMessage(e.target.elements.message.value); }
    else if (e.target.id === 'reply-form') { e.preventDefault(); sendHumanReply(e.target); }
    else if (e.target.id === 'note-form') { e.preventDefault(); saveInternalNote(e.target); }
    else if (e.target.id === 'social-sync-form') {
      e.preventDefault();
      const channelKey = e.target.dataset.channel;
      const manualText = String(e.target.elements.manualText?.value || '').trim();
      const profileUrl = String(e.target.elements.profileUrl?.value || '').trim();
      const btn = e.target.querySelector('[type=submit]');
      if (manualText.length >= 15 || profileUrl) {
        researchSocialLink({ channelKey, url: profileUrl, manualText, button: btn });
      } else {
        showToast('Pegá el enlace de tu red social/Linktree o escribí la info de tu negocio para autocompletar.');
      }
    }
    else if (e.target.id === 'website-embed-form') {
      e.preventDefault();
      const fd = new FormData(e.target);
      state.business.readHostPage = fd.has('readHostPage');
      save(); render(); showToast('Preferencia de lectura del injerto guardada.');
    }
    else if (e.target.id === 'social-connect-form') {
      e.preventDefault();
      const channelKey = e.target.dataset.channel;
      const fd = new FormData(e.target);
      const idKey = channelKey === 'whatsapp' ? 'phoneNumberId' : channelKey === 'instagram' ? 'accountId' : 'pageId';
      const newToken = String(fd.get('accessToken') || '').trim();
      const newSecret = String(fd.get('metaAppSecret') || '').trim();
      const prevCh = state.business.channels || {};
      const prevNet = prevCh[channelKey] || {};
      state.business.channels = {
        ...prevCh,
        metaVerifyToken: String(fd.get('metaVerifyToken') || '').trim(),
        metaAppSecret: newSecret,
        [channelKey]: {
          ...prevNet,
          enabled: fd.has('enabled'),
          [idKey]: String(fd.get(idKey) || '').trim(),
          accessToken: newToken
        }
      };
      save().then(() => { render(); showToast('Configuración de red social guardada y cifrada.'); });
    }
    else if (e.target.id === 'inline-social-sim') {
      e.preventDefault();
      const channelKey = e.target.dataset.channel;
      const message = String(e.target.elements.message?.value || '').trim();
      const btn = e.target.querySelector('[type=submit]');
      if (!message) return;
      if (btn) { btn.disabled = true; btn.textContent = 'Respondiendo…'; }
      apiRequest('/api/channels/test', { method: 'POST', body: JSON.stringify({ channelKey, message }) })
        .then(data => { state = data.workspace; setView('inbox'); showToast('Respuesta generada en la Bandeja.'); })
        .catch(err => { if (btn) { btn.disabled = false; btn.textContent = 'Simular y ver en Bandeja →'; } showToast(err.message || 'No se pudo simular.'); });
    }
    else if (e.target.id === 'assistant-settings-form') {
      e.preventDefault();
      const fd = new FormData(e.target);
      state.business.assistantName = String(fd.get('assistantName') || '').trim() || 'Asistente';
      state.business.personality = String(fd.get('personality') || '');
      state.business.widgetPosition = String(fd.get('widgetPosition') || 'right') === 'left' ? 'left' : 'right';
      state.business.greeting = String(fd.get('greeting') || '').trim();
      state.business.proactiveMessage = String(fd.get('proactiveMessage') || '').trim();
      state.business.customInstructions = String(fd.get('customInstructions') || '').trim();
      state.business.handoffMessage = String(fd.get('handoffMessage') || '').trim();
      state.business.offTopicMessage = String(fd.get('offTopicMessage') || '').trim();
      state.business.strictServiceOnly = fd.has('strictServiceOnly');
      state.business.readHostPage = fd.has('readHostPage');
      state.business.suggestions = String(fd.get('suggestions') || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 6);
      state.business.allowedDomains = String(fd.get('allowedDomains') || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 20);
      state.business.color = String(fd.get('color') || '#348365');
      state.business.enabled = fd.has('enabled');
      save(); render(); showToast('Personalización y widget guardados.');
    }
  });

  document.addEventListener('change', e => {
    if (e.target.classList.contains('lead-status')) {
      const l = state.leads.find(x => x.id === e.target.dataset.id);
      if (l) { l.status = e.target.value; save(); showToast('Estado del contacto actualizado.'); }
    }
  });

  document.addEventListener('input', e => {
    if (e.target.id === 'inbox-search' || e.target.classList.contains('section-search')) {
      const pos = e.target.selectionStart;
      searchTerm = e.target.value;
      const view = state.currentView;
      render();
      const replacement = view === 'inbox' ? document.querySelector('#inbox-search') : document.querySelector('.section-search');
      if (replacement) { replacement.focus(); replacement.setSelectionRange(pos, pos); }
    }
  });

  document.querySelector('#global-search').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      const query = e.target.value.trim();
      setView('inbox', query);
      document.querySelector('#inbox-search')?.focus();
    }
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') closeModal();
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      const input = document.querySelector('#global-search');
      input.focus();
      input.select();
    }
  });

  initialize();
})();
