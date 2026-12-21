const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');

const ROOT = __dirname;
loadEnvFile();

const { createStorage } = require('./lib/storage');
const { cleanString, chunkText, fetchUrlKnowledge, fetchWebsiteKnowledge, detectTopicAndSentiment, normalizeSocialInput } = require('./lib/knowledge');
const { getAiStatus, generateReply, testAiConnection, extractBusinessProfileFromText } = require('./lib/ai');
const { safeEqual, verifyMetaSignature, parseMetaWebhookPayload, sendMetaMessage, verifyMetaChannelConnection, fetchMetaSocialKnowledge } = require('./lib/meta');
const { encryptSecret, decryptSecret, maskSecret } = require('./lib/crypto');

const storage = createStorage({ rootDir: ROOT });
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const scrypt = promisify(crypto.scrypt);
const MAX_BODY = 2 * 1024 * 1024;
const sessionsMaxAge = 1000 * 60 * 60 * 24 * 30;
const rateLimits = new Map();

function loadEnvFile() {
  const filename = path.join(ROOT, '.env');
  if (!fs.existsSync(filename)) return;
  for (const line of fs.readFileSync(filename, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!match || match[1].startsWith('#') || process.env[match[1]]) continue;
    process.env[match[1]] = match[2].replace(/^(["'])(.*)\1$/, '$2');
  }
}

function json(res, status, data, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(data));
}

function newWorkspace(name, publicId) {
  return {
    publicId,
    business: {
      name,
      industry: '',
      about: '',
      address: '',
      hours: '',
      phone: '',
      email: '',
      payments: '',
      assistantName: 'Asistente',
      personality: 'Cálida y profesional',
      greeting: `¡Hola! Soy el asistente de ${name}. ¿En qué te puedo ayudar?`,
      proactiveMessage: '¿Tenés alguna consulta? Escribinos acá.',
      handoffMessage: `Ya derivé tu consulta al equipo de ${name}. Un asesor va a responderte por este chat en cuanto esté disponible.`,
      offTopicMessage: `Solo puedo responder consultas relacionadas con los servicios y la información de ${name}. ¿En qué servicio te puedo ayudar?`,
      strictServiceOnly: true,
      readHostPage: true,
      websiteUrl: '',
      fallbackMessage: '',
      customInstructions: '',
      color: '#348365',
      widgetPosition: 'right',
      suggestions: ['¿Qué horarios tienen?', '¿Cuáles son los precios?', '¿Dónde están ubicados?'],
      allowedDomains: [],
      quickReplies: [
        '¡Hola! Ya te atiendo personalmente. ¿En qué te puedo ayudar?',
        'Gracias por escribirnos. Te confirmo ese dato en unos minutos.',
        '¿Podrías dejarnos tu teléfono o correo para continuar?'
      ],
      channels: {
        metaVerifyToken: crypto.randomBytes(12).toString('hex'),
        metaAppSecret: '',
        whatsapp: { enabled: false, phoneNumberId: '', accessToken: '', profileUrl: '', verifiedName: '', lastSyncedAt: '' },
        instagram: { enabled: false, accountId: '', accessToken: '', profileUrl: '', verifiedName: '', lastSyncedAt: '' },
        messenger: { enabled: false, pageId: '', accessToken: '', profileUrl: '', verifiedName: '', lastSyncedAt: '' }
      },
      enabled: true
    },
    services: [],
    faqs: [],
    knowledgeSources: [],
    leads: [],
    conversations: [],
    sandboxMessages: [],
    selectedConversation: '',
    currentView: 'overview',
    onboardingComplete: false
  };
}

function cleanStringArray(value, maxItems, maxLen) {
  if (!Array.isArray(value)) return [];
  return value.map(item => cleanString(item, maxLen)).filter(Boolean).slice(0, maxItems);
}

function keepOrEncryptSecret(incoming, current, maxLen) {
  const next = cleanString(incoming, maxLen);
  if (next) return encryptSecret(next);
  return cleanString(current, maxLen);
}

function cleanChannels(input, current) {
  const cur = current && typeof current === 'object' ? current : {};
  const src = input && typeof input === 'object' ? input : cur;
  const curWa = cur.whatsapp || {};
  const curIg = cur.instagram || {};
  const curMs = cur.messenger || {};
  const wa = src.whatsapp && typeof src.whatsapp === 'object' ? src.whatsapp : curWa;
  const ig = src.instagram && typeof src.instagram === 'object' ? src.instagram : curIg;
  const ms = src.messenger && typeof src.messenger === 'object' ? src.messenger : curMs;
  return {
    metaVerifyToken: cleanString(src.metaVerifyToken, 80) || cleanString(cur.metaVerifyToken, 80) || crypto.randomBytes(12).toString('hex'),
    metaAppSecret: keepOrEncryptSecret(src.metaAppSecret, cur.metaAppSecret, 500),
    whatsapp: {
      enabled: Boolean(wa.enabled),
      phoneNumberId: cleanString(wa.phoneNumberId, 80),
      accessToken: keepOrEncryptSecret(wa.accessToken, curWa.accessToken, 1200),
      profileUrl: cleanString(wa.profileUrl, 300),
      verifiedName: cleanString(wa.verifiedName, 120),
      lastSyncedAt: cleanString(wa.lastSyncedAt, 40)
    },
    instagram: {
      enabled: Boolean(ig.enabled),
      accountId: cleanString(ig.accountId, 80),
      accessToken: keepOrEncryptSecret(ig.accessToken, curIg.accessToken, 1200),
      profileUrl: cleanString(ig.profileUrl, 300),
      verifiedName: cleanString(ig.verifiedName, 120),
      lastSyncedAt: cleanString(ig.lastSyncedAt, 40)
    },
    messenger: {
      enabled: Boolean(ms.enabled),
      pageId: cleanString(ms.pageId, 80),
      accessToken: keepOrEncryptSecret(ms.accessToken, curMs.accessToken, 1200),
      profileUrl: cleanString(ms.profileUrl, 300),
      verifiedName: cleanString(ms.verifiedName, 120),
      lastSyncedAt: cleanString(ms.lastSyncedAt, 40)
    }
  };
}

function decryptedChannelConfig(workspace, channelKey) {
  const ch = workspace?.business?.channels?.[channelKey] || {};
  return { ...ch, accessToken: decryptSecret(ch.accessToken) };
}

function sanitizeWorkspaceForClient(workspace) {
  if (!workspace || typeof workspace !== 'object') return workspace;
  const ch = workspace.business?.channels || {};
  const maskCh = c => ({
    ...(c || {}),
    accessToken: '',
    hasAccessToken: Boolean(decryptSecret(c?.accessToken)),
    accessTokenMasked: maskSecret(c?.accessToken)
  });
  return {
    ...workspace,
    business: {
      ...(workspace.business || {}),
      channels: {
        ...ch,
        metaAppSecret: '',
        hasMetaAppSecret: Boolean(decryptSecret(ch.metaAppSecret)),
        whatsapp: maskCh(ch.whatsapp),
        instagram: maskCh(ch.instagram),
        messenger: maskCh(ch.messenger)
      }
    }
  };
}

function cleanWorkspace(input, current) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('El contenido del espacio no es válido.');
  }
  const curBiz = current?.business || {};
  const b = input.business && typeof input.business === 'object' ? input.business : {};
  const color = /^#[0-9a-f]{6}$/i.test(cleanString(b.color, 7)) ? b.color : (curBiz.color || '#348365');
  const business = {
    name: cleanString(b.name, 120) || curBiz.name || 'Mi negocio',
    industry: cleanString(b.industry, 120),
    about: cleanString(b.about, 3000),
    address: cleanString(b.address, 500),
    hours: cleanString(b.hours, 300),
    phone: cleanString(b.phone, 100),
    email: cleanString(b.email, 200),
    payments: cleanString(b.payments, 600),
    assistantName: cleanString(b.assistantName, 80) || 'Asistente',
    personality: cleanString(b.personality, 100) || 'Cálida y profesional',
    greeting: cleanString(b.greeting, 1000),
    proactiveMessage: cleanString(b.proactiveMessage, 220),
    handoffMessage: cleanString(b.handoffMessage, 600),
    offTopicMessage: cleanString(b.offTopicMessage, 600),
    strictServiceOnly: b.strictServiceOnly !== false,
    readHostPage: b.readHostPage !== false,
    websiteUrl: cleanString(b.websiteUrl, 300),
    fallbackMessage: cleanString(b.fallbackMessage, 600),
    customInstructions: cleanString(b.customInstructions, 3000),
    color,
    widgetPosition: b.widgetPosition === 'left' ? 'left' : 'right',
    suggestions: Array.isArray(b.suggestions) ? cleanStringArray(b.suggestions, 6, 120) : (curBiz.suggestions || []),
    allowedDomains: Array.isArray(b.allowedDomains)
      ? cleanStringArray(b.allowedDomains, 20, 120).map(d => d.toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
      : (curBiz.allowedDomains || []),
    quickReplies: Array.isArray(b.quickReplies) ? cleanStringArray(b.quickReplies, 12, 300) : (curBiz.quickReplies || []),
    channels: cleanChannels(b.channels, curBiz.channels),
    enabled: b.enabled !== false
  };

  const services = (Array.isArray(input.services) ? input.services : []).slice(0, 200).map((s, i) => ({
    id: cleanString(s?.id, 80) || `service-${i}`,
    name: cleanString(s?.name, 120),
    description: cleanString(s?.description, 1000),
    price: Number.isFinite(Number(s?.price)) ? Math.max(0, Math.min(1e10, Number(s.price))) : 0,
    duration: Number.isFinite(Number(s?.duration)) ? Math.max(0, Math.min(10000, Number(s.duration))) : 0,
    active: s?.active !== false
  })).filter(s => s.name);

  const faqs = (Array.isArray(input.faqs) ? input.faqs : []).slice(0, 300).map((f, i) => ({
    id: cleanString(f?.id, 80) || `faq-${i}`,
    question: cleanString(f?.question, 300),
    answer: cleanString(f?.answer, 3000),
    category: cleanString(f?.category, 100) || 'General'
  })).filter(f => f.question && f.answer);

  const rawSources = Array.isArray(input.knowledgeSources)
    ? input.knowledgeSources
    : (Array.isArray(current?.knowledgeSources) ? current.knowledgeSources : []);

  const knowledgeSources = rawSources.slice(0, 30).map((src, i) => ({
    id: cleanString(src?.id, 80) || `src-${i}`,
    type: ['url', 'social'].includes(src?.type) ? src.type : 'document',
    platform: ['whatsapp', 'instagram', 'messenger'].includes(src?.platform) ? src.platform : '',
    title: cleanString(src?.title, 160),
    url: cleanString(src?.url, 600),
    chunks: (Array.isArray(src?.chunks) ? src.chunks : []).slice(0, 50).map(c => cleanString(c, 1200)).filter(Boolean),
    charCount: Number.isFinite(Number(src?.charCount)) ? Math.max(0, Number(src.charCount)) : 0,
    updatedAt: cleanString(src?.updatedAt, 40) || new Date().toISOString()
  })).filter(src => src.title && src.chunks.length);

  const leads = (Array.isArray(input.leads) ? input.leads : []).slice(0, 5000).map((l, i) => ({
    id: cleanString(l?.id, 80) || `lead-${i}`,
    name: cleanString(l?.name, 120),
    email: cleanString(l?.email, 200),
    phone: cleanString(l?.phone, 100),
    need: cleanString(l?.need, 1000),
    source: cleanString(l?.source, 100),
    createdAt: cleanString(l?.createdAt, 40) || new Date().toISOString(),
    status: ['Nuevo', 'Contactado', 'Calificado', 'Cerrado'].includes(l?.status) ? l.status : 'Nuevo'
  })).filter(l => l.name);

  const conversations = (Array.isArray(input.conversations) ? input.conversations : []).slice(0, 1000).map((c, i) => ({
    id: cleanString(c?.id, 100) || `conversation-${i}`,
    name: cleanString(c?.name, 120),
    initials: cleanString(c?.initials, 10),
    channel: cleanString(c?.channel, 100),
    channelKey: ['whatsapp', 'instagram', 'messenger'].includes(c?.channelKey) ? c.channelKey : '',
    externalUserId: cleanString(c?.externalUserId, 120),
    processedIds: Array.isArray(c?.processedIds) ? cleanStringArray(c.processedIds, 60, 140) : [],
    status: ['Abierta', 'Pendiente', 'Resuelta'].includes(c?.status) ? c.status : 'Abierta',
    time: cleanString(c?.time, 40) || new Date().toISOString(),
    topic: cleanString(c?.topic, 200) || 'Consulta general',
    sentiment: ['Neutral', 'Positivo', 'Urgente'].includes(c?.sentiment) ? c.sentiment : 'Neutral',
    botPaused: Boolean(c?.botPaused),
    needsHuman: Boolean(c?.needsHuman),
    notes: cleanString(c?.notes, 2000),
    rating: Number.isInteger(Number(c?.rating)) && Number(c.rating) >= 1 && Number(c.rating) <= 5 ? Number(c.rating) : null,
    ratingComment: cleanString(c?.ratingComment, 500),
    messages: (Array.isArray(c?.messages) ? c.messages : []).slice(-200).map(m => ({
      from: ['visitor', 'assistant', 'human'].includes(m?.from) ? m.from : 'visitor',
      text: cleanString(m?.text, 4000),
      time: cleanString(m?.time, 40) || new Date().toISOString(),
      mode: cleanString(m?.mode, 20)
    }))
  })).filter(c => c.id && c.name);

  const sandboxMessages = (Array.isArray(input.sandboxMessages) ? input.sandboxMessages : []).slice(-100).map(m => ({
    from: m?.from === 'assistant' ? 'assistant' : 'user',
    text: cleanString(m?.text, 4000),
    mode: cleanString(m?.mode, 20)
  })).filter(m => m.text);

  return {
    publicId: current.publicId,
    business,
    services,
    faqs,
    knowledgeSources,
    leads,
    conversations,
    sandboxMessages,
    selectedConversation: cleanString(input.selectedConversation, 100),
    currentView: cleanString(input.currentView, 30) || 'overview',
    onboardingComplete: Boolean(input.onboardingComplete)
  };
}

function mergeServerWidgetData(cleaned, current) {
  const incomingLeadIds = new Set(cleaned.leads.map(l => l.id));
  const missingWidgetLeads = (current.leads || []).filter(l => l.source === 'Widget web' && !incomingLeadIds.has(l.id));
  const leads = [...missingWidgetLeads, ...cleaned.leads].slice(0, 5000);

  const EXTERNAL_CHANNELS = new Set(['Widget web', 'WhatsApp', 'Instagram', 'Messenger']);
  const incomingConvs = new Map(cleaned.conversations.map(c => [c.id, c]));
  const extraWidgetConvs = [];
  for (const existing of (current.conversations || [])) {
    if (!EXTERNAL_CHANNELS.has(existing.channel)) continue;
    const incoming = incomingConvs.get(existing.id);
    if (!incoming) {
      extraWidgetConvs.push(existing);
      continue;
    }
    const existingHumanKeys = new Set(
      (existing.messages || []).filter(m => m.from === 'human').map(m => `${m.time}|${m.text}`)
    );
    const addedHuman = (incoming.messages || []).filter(
      m => m.from === 'human' && !existingHumanKeys.has(`${m.time}|${m.text}`)
    );
    if ((existing.messages || []).length > (incoming.messages || []).length || addedHuman.length) {
      incoming.messages = [...(existing.messages || []), ...addedHuman].slice(-200);
      incoming.time = new Date(existing.time) > new Date(incoming.time) ? existing.time : incoming.time;
    }
    if (existing.rating && !incoming.rating) {
      incoming.rating = existing.rating;
      incoming.ratingComment = existing.ratingComment || '';
    }
  }
  const conversations = [...extraWidgetConvs, ...cleaned.conversations].slice(0, 1000);
  return { ...cleaned, leads, conversations };
}

function cookies(req) {
  const result = {};
  for (const pair of (req.headers.cookie || '').split(';')) {
    const i = pair.indexOf('='); if (i < 0) continue;
    const key = pair.slice(0, i).trim();
    if (!key) continue;
    const raw = pair.slice(i + 1).trim();
    try { result[key] = decodeURIComponent(raw); }
    catch { result[key] = raw; }
  }
  return result;
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function findAuth(req) {
  const token = cookies(req).nexo_session;
  if (!token) return null;
  const session = await storage.findSession(tokenHash(token));
  if (!session) return null;
  const user = await storage.findUserById(session.userId);
  if (!user) return null;
  const workspace = await storage.getBusinessById(user.businessId);
  if (!workspace) return null;
  return { user, workspace: cleanWorkspace(workspace, workspace) };
}

function isHttpsRequest(req) {
  return process.env.COOKIE_SECURE === 'true' || req.headers['x-forwarded-proto'] === 'https' || Boolean(req.socket?.encrypted);
}

function setSessionCookie(res, token, req) {
  const secure = isHttpsRequest(req);
  res.setHeader('Set-Cookie', `nexo_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(sessionsMaxAge / 1000)}${secure ? '; Secure' : ''}`);
}

function clearSessionCookie(res, req) {
  const secure = isHttpsRequest(req);
  res.setHeader('Set-Cookie', `nexo_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? '; Secure' : ''}`);
}

function checkSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = req.headers.host;
  return origin === `http://${host}` || origin === `https://${host}`;
}

function isAllowedWidgetDomain(req, workspace) {
  const allowed = workspace?.business?.allowedDomains || [];
  if (!allowed.length) return true;
  const raw = req.headers.origin || req.headers.referer || '';
  if (!raw) return true;
  try {
    const reqHost = new URL(raw).hostname.toLowerCase();
    const serverHost = String(req.headers.host || '').split(':')[0].toLowerCase();
    if (reqHost === serverHost || reqHost === 'localhost' || reqHost === '127.0.0.1') return true;
    return allowed.some(domain => {
      const clean = domain.toLowerCase().split(':')[0];
      return reqHost === clean || reqHost.endsWith(`.${clean}`);
    });
  } catch {
    return false;
  }
}

function consumeLimit(key, max, windowMs) {
  const now = Date.now();
  if (rateLimits.size > 1000) {
    for (const [k, v] of rateLimits.entries()) {
      if (v.until < now) rateLimits.delete(k);
    }
  }
  const entry = rateLimits.get(key);
  if (!entry || entry.until < now) { rateLimits.set(key, { count: 1, until: now + windowMs }); return true; }
  entry.count += 1; return entry.count <= max;
}

async function bodyRawAndJson(req) {
  if (req.body !== undefined) {
    const rawStr = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
    if (Buffer.byteLength(rawStr, 'utf8') > MAX_BODY) throw Object.assign(new Error('La solicitud es demasiado grande.'), { status: 413 });
    try {
      const jsonBody = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      return { raw: Buffer.from(rawStr, 'utf8'), json: jsonBody };
    } catch {
      throw Object.assign(new Error('El contenido no es JSON válido.'), { status: 400 });
    }
  }
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('La solicitud es demasiado grande.'), { status: 413 });
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  try { return { raw, json: JSON.parse(raw.toString('utf8') || '{}') }; }
  catch { throw Object.assign(new Error('El JSON recibido no es válido.'), { status: 400 }); }
}

async function bodyJson(req) {
  const parsed = await bodyRawAndJson(req);
  return parsed.json;
}

async function needAuth(req, res) {
  const auth = await findAuth(req);
  if (!auth) { json(res, 401, { error: 'Iniciá sesión para continuar.' }); return null; }
  return auth;
}

function appendConversation(workspace, id, name, channel, userMessage, answer, mode, meta = {}) {
  let conversation = workspace.conversations.find(c => c.id === id);
  if (!conversation) {
    conversation = {
      id,
      name,
      initials: name.split(/\s+/).slice(0, 2).map(x => x[0] || '').join('').toUpperCase(),
      channel,
      channelKey: meta.channelKey || '',
      externalUserId: meta.externalUserId || '',
      processedIds: [],
      status: 'Abierta',
      time: new Date().toISOString(),
      topic: meta.topic || 'Consulta general',
      sentiment: meta.sentiment || 'Neutral',
      botPaused: false,
      needsHuman: false,
      notes: '',
      rating: null,
      ratingComment: '',
      messages: []
    };
    workspace.conversations.unshift(conversation);
  }
  const timestamp = new Date().toISOString();
  conversation.time = timestamp;
  if (meta.topic && meta.topic !== 'Consulta general') conversation.topic = meta.topic;
  if (meta.sentiment && (meta.sentiment === 'Urgente' || conversation.sentiment === 'Neutral')) {
    conversation.sentiment = meta.sentiment;
  }
  if (userMessage) {
    conversation.messages.push({ from: 'visitor', text: userMessage, time: timestamp });
  }
  if (answer) {
    conversation.messages.push({ from: 'assistant', text: answer, time: new Date().toISOString(), mode });
  }
  conversation.messages = conversation.messages.slice(-200);
  return conversation;
}

function sessionInfo(auth) {
  const ai = getAiStatus();
  return {
    authenticated: Boolean(auth),
    user: auth ? { id: auth.user.id, name: auth.user.name, email: auth.user.email, businessId: auth.user.businessId } : null,
    aiConfigured: ai.configured,
    aiProvider: ai.provider,
    aiModel: ai.model,
    storageMode: storage.mode,
    publicSignupEnabled: process.env.ALLOW_PUBLIC_SIGNUP !== 'false',
    inviteRequired: Boolean(process.env.INVITE_CODE)
  };
}

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function serveDemoPage(res, workspace) {
  const b = workspace.business;
  const html = `<!doctype html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Demo del widget — ${escapeHtml(b.name)}</title>
  <style>
    body{margin:0;font-family:Inter,'Segoe UI',system-ui,sans-serif;background:linear-gradient(155deg,#f3f7f4,#e7efe9);color:#152720;min-height:100vh;display:grid;place-items:center;padding:24px}
    .card{max-width:640px;width:100%;background:#fff;border:1px solid #dfe9e2;border-radius:22px;padding:34px;box-shadow:0 20px 60px #142d2414}
    .tag{display:inline-block;padding:5px 10px;border-radius:999px;background:#e4f2e9;color:#247453;font-size:11px;font-weight:700;letter-spacing:.7px;text-transform:uppercase}
    h1{margin:14px 0 8px;font-size:28px;letter-spacing:-.8px}
    p{color:#5e7066;line-height:1.65;font-size:14px}
    .meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;margin:20px 0}
    .box{padding:12px 14px;border-radius:12px;background:#f7faf7;border:1px solid #e6eee8;font-size:12px}
    .box strong{display:block;margin-bottom:4px;color:#1b3328}
    a.back{display:inline-block;margin-top:8px;color:#287253;font-weight:700;font-size:13px;text-decoration:none}
  </style>
</head>
<body>
  <main class="card">
    <span class="tag">Vista previa real del widget</span>
    <h1>${escapeHtml(b.name)}</h1>
    <p>${escapeHtml(b.about || 'Esta es una página de ejemplo con tu widget real de Nexo incrustado. Abrí la burbuja de chat en la esquina inferior para probar conversaciones, derivación a humano, leads y calificación CSAT.')}</p>
    <div class="meta">
      <div class="box"><strong>Asistente</strong>${escapeHtml(b.assistantName)}</div>
      <div class="box"><strong>Horario</strong>${escapeHtml(b.hours || 'Sin definir')}</div>
      <div class="box"><strong>Contacto</strong>${escapeHtml(b.phone || b.email || 'Sin definir')}</div>
    </div>
    <a class="back" href="/">← Volver al panel de Nexo</a>
  </main>
  <script src="/widget.js" data-business="${escapeHtml(workspace.publicId)}" defer></script>
</body>
</html>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}

function mimeType(file) {
  return ({ '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' })[path.extname(file)] || 'application/octet-stream';
}

function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html'; }
  catch { json(res, 400, { error: 'Ruta no válida.' }); return; }
  if (!new Set(['index.html', 'app.js', 'styles.css', 'widget.js']).has(rel)) { json(res, 404, { error: 'No encontrado.' }); return; }
  const file = path.resolve(ROOT, rel);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { json(res, 404, { error: 'No encontrado.' }); return; }
  res.writeHead(200, {
    'Content-Type': mimeType(file),
    'Cache-Control': path.basename(file) === 'index.html' ? 'no-store' : 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
  });
  fs.createReadStream(file).pipe(res);
}

async function handleRequest(req, res) {
  const host = req.headers.host || `${HOST}:${PORT}`;
  let pathname;
  try { pathname = new URL(req.url, `http://${host}`).pathname; }
  catch { json(res, 400, { error: 'URL no válida.' }); return; }

  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = forwarded || req.socket?.remoteAddress || 'unknown';
  const publicPath = pathname.startsWith('/api/public/') || pathname.startsWith('/api/webhooks/') || pathname === '/widget.js';
  if (publicPath) res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS' && pathname.startsWith('/api/public/')) {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Accept',
      'Access-Control-Max-Age': '600'
    });
    res.end();
    return;
  }
  if (pathname.startsWith('/api/') && !checkSameOrigin(req) && !publicPath) {
    json(res, 403, { error: 'Origen de solicitud no permitido.' });
    return;
  }

  try {
    // Health endpoint
    if (pathname === '/api/health' && req.method === 'GET') {
      const ai = getAiStatus();
      json(res, 200, { status: 'healthy', storageMode: storage.mode, aiConfigured: ai.configured, aiProvider: ai.provider });
      return;
    }

    // Auth
    if (pathname === '/api/auth/session' && req.method === 'GET') {
      const auth = await findAuth(req);
      json(res, 200, sessionInfo(auth));
      return;
    }

    if (pathname === '/api/auth/register' && req.method === 'POST') {
      if (process.env.ALLOW_PUBLIC_SIGNUP === 'false') {
        json(res, 403, { error: 'El registro público está deshabilitado en esta instalación.' });
        return;
      }
      if (!consumeLimit(`auth:${ip}`, 10, 15 * 60 * 1000)) { json(res, 429, { error: 'Demasiados intentos. Esperá unos minutos y volvé a probar.' }); return; }
      const body = await bodyJson(req);
      if (process.env.INVITE_CODE && !safeEqual(cleanString(body.inviteCode, 120), process.env.INVITE_CODE)) {
        json(res, 403, { error: 'Código de invitación inválido.' });
        return;
      }
      const name = cleanString(body.name, 120);
      const businessName = cleanString(body.businessName, 120);
      const email = cleanString(body.email, 200).toLowerCase();
      const password = String(body.password || '');
      if (name.length < 2 || businessName.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 10 || password.length > 200) {
        json(res, 400, { error: 'Completá nombre y negocio; usá un correo válido y una contraseña de 10 caracteres o más.' });
        return;
      }
      if (await storage.findUserByEmail(email)) {
        json(res, 409, { error: 'Ya existe una cuenta con ese correo. Iniciá sesión.' });
        return;
      }
      const userId = crypto.randomUUID();
      const businessId = crypto.randomUUID();
      const salt = crypto.randomBytes(16).toString('hex');
      const passwordHash = (await scrypt(password, salt, 64)).toString('hex');
      const workspace = newWorkspace(businessName, crypto.randomBytes(18).toString('hex'));
      const user = { id: userId, businessId, name, email, salt, passwordHash, createdAt: new Date().toISOString() };
      await storage.createUserWithBusiness(user, workspace);
      const token = crypto.randomBytes(32).toString('base64url');
      await storage.createSession({ tokenHash: tokenHash(token), userId, expiresAt: Date.now() + sessionsMaxAge });
      setSessionCookie(res, token, req);
      json(res, 201, sessionInfo({ user, workspace }));
      return;
    }

    if (pathname === '/api/auth/login' && req.method === 'POST') {
      if (!consumeLimit(`auth:${ip}`, 10, 15 * 60 * 1000)) { json(res, 429, { error: 'Demasiados intentos. Esperá unos minutos y volvé a probar.' }); return; }
      const body = await bodyJson(req);
      const email = cleanString(body.email, 200).toLowerCase();
      const password = String(body.password || '');
      const user = await storage.findUserByEmail(email);
      const hash = user ? await scrypt(password, user.salt, 64) : await scrypt(password || 'invalid', 'nexo-invalid-salt', 64);
      if (!user || !crypto.timingSafeEqual(hash, Buffer.from(user.passwordHash, 'hex'))) {
        json(res, 401, { error: 'Correo o contraseña incorrectos.' });
        return;
      }
      const token = crypto.randomBytes(32).toString('base64url');
      await storage.createSession({ tokenHash: tokenHash(token), userId: user.id, expiresAt: Date.now() + sessionsMaxAge });
      await storage.pruneExpiredSessions();
      const workspace = await storage.getBusinessById(user.businessId);
      setSessionCookie(res, token, req);
      json(res, 200, sessionInfo({ user, workspace }));
      return;
    }

    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      const token = cookies(req).nexo_session;
      if (token) await storage.deleteSession(tokenHash(token));
      clearSessionCookie(res, req);
      json(res, 200, { ok: true });
      return;
    }

    // Workspace CRUD
    if (pathname === '/api/workspace' && req.method === 'GET') {
      const auth = await needAuth(req, res); if (!auth) return;
      json(res, 200, { workspace: sanitizeWorkspaceForClient(auth.workspace) });
      return;
    }

    if (pathname === '/api/workspace' && req.method === 'PUT') {
      const auth = await needAuth(req, res); if (!auth) return;
      const body = await bodyJson(req);
      try {
        const cleaned = cleanWorkspace(body, auth.workspace);
        const merged = mergeServerWidgetData(cleaned, auth.workspace);
        await storage.saveBusiness(auth.user.businessId, merged);
        json(res, 200, { workspace: sanitizeWorkspaceForClient(merged) });
      } catch (error) {
        json(res, 400, { error: error.message });
      }
      return;
    }

    // Knowledge Sources (URL & Document ingestion)
    if (pathname === '/api/knowledge/url' && req.method === 'POST') {
      const auth = await needAuth(req, res); if (!auth) return;
      if (!consumeLimit(`kb:${ip}:${auth.workspace.publicId}`, 15, 10 * 60 * 1000)) {
        json(res, 429, { error: 'Demasiadas importaciones seguidas. Esperá unos minutos.' });
        return;
      }
      const body = await bodyJson(req);
      const url = cleanString(body.url, 600);
      if (!url) { json(res, 400, { error: 'Ingresá una URL válida.' }); return; }
      try {
        const imported = await fetchWebsiteKnowledge(url, { maxSubpages: 4 });
        const source = {
          id: `src-${crypto.randomUUID().slice(0, 8)}`,
          type: 'url',
          title: cleanString(body.title, 160) || imported.title,
          url: imported.url,
          chunks: imported.chunks,
          charCount: imported.charCount,
          updatedAt: new Date().toISOString()
        };
        const existingIdx = auth.workspace.knowledgeSources.findIndex(s => s.url && s.url === source.url);
        if (existingIdx >= 0) auth.workspace.knowledgeSources[existingIdx] = source;
        else auth.workspace.knowledgeSources.unshift(source);
        const updated = cleanWorkspace(auth.workspace, auth.workspace);
        await storage.saveBusiness(auth.user.businessId, updated);
        json(res, 201, { source, pagesCrawled: imported.pagesCrawled || 1, workspace: sanitizeWorkspaceForClient(updated) });
      } catch (error) {
        json(res, 400, { error: error.message || 'No se pudo importar esa página.' });
      }
      return;
    }

    if (pathname === '/api/knowledge/document' && req.method === 'POST') {
      const auth = await needAuth(req, res); if (!auth) return;
      const body = await bodyJson(req);
      const title = cleanString(body.title, 160);
      const content = cleanString(body.content, 120000);
      if (title.length < 2 || content.length < 20) {
        json(res, 400, { error: 'Ingresá un título y al menos 20 caracteres de contenido.' });
        return;
      }
      const chunks = chunkText(content);
      if (!chunks.length) { json(res, 400, { error: 'No se pudo extraer texto útil del documento.' }); return; }
      const source = {
        id: `src-${crypto.randomUUID().slice(0, 8)}`,
        type: 'document',
        title,
        url: '',
        chunks,
        charCount: content.length,
        updatedAt: new Date().toISOString()
      };
      auth.workspace.knowledgeSources.unshift(source);
      const updated = cleanWorkspace(auth.workspace, auth.workspace);
      await storage.saveBusiness(auth.user.businessId, updated);
      json(res, 201, { source, workspace: sanitizeWorkspaceForClient(updated) });
      return;
    }

    const deleteSource = pathname.match(/^\/api\/knowledge\/([a-zA-Z0-9_-]{3,80})$/);
    if (deleteSource && req.method === 'DELETE') {
      const auth = await needAuth(req, res); if (!auth) return;
      auth.workspace.knowledgeSources = auth.workspace.knowledgeSources.filter(s => s.id !== deleteSource[1]);
      const updated = cleanWorkspace(auth.workspace, auth.workspace);
      await storage.saveBusiness(auth.user.businessId, updated);
      json(res, 200, { workspace: sanitizeWorkspaceForClient(updated) });
      return;
    }

    // AI connection test (Gemini / OpenAI / compatible)
    if (pathname === '/api/ai/test' && req.method === 'POST') {
      const auth = await needAuth(req, res); if (!auth) return;
      const result = await testAiConnection();
      json(res, result.ok ? 200 : 400, result);
      return;
    }

    // Human reply from Inbox (persists + dispatches outbound to WhatsApp/Instagram/Messenger)
    const convReply = pathname.match(/^\/api\/conversations\/([a-zA-Z0-9_-]{2,100})\/reply$/);
    if (convReply && req.method === 'POST') {
      const auth = await needAuth(req, res); if (!auth) return;
      const body = await bodyJson(req);
      const text = cleanString(body.text, 4000);
      if (!text) { json(res, 400, { error: 'Escribí una respuesta.' }); return; }
      const conv = auth.workspace.conversations.find(c => c.id === convReply[1]);
      if (!conv) { json(res, 404, { error: 'Conversación no encontrada.' }); return; }

      let delivered = true;
      let deliveryError = '';
      if (['whatsapp', 'instagram', 'messenger'].includes(conv.channelKey) && conv.externalUserId) {
        const channelConfig = decryptedChannelConfig(auth.workspace, conv.channelKey);
        const sent = await sendMetaMessage({
          channelKey: conv.channelKey,
          channelConfig,
          recipientId: conv.externalUserId,
          text
        });
        delivered = sent.ok;
        deliveryError = sent.error || '';
      }

      conv.messages.push({ from: 'human', text, time: new Date().toISOString() });
      conv.messages = conv.messages.slice(-200);
      conv.time = new Date().toISOString();
      conv.botPaused = true;
      conv.needsHuman = false;
      if (conv.status === 'Resuelta') conv.status = 'Abierta';

      const updated = cleanWorkspace(auth.workspace, auth.workspace);
      await storage.saveBusiness(auth.user.businessId, updated);
      json(res, 200, { workspace: sanitizeWorkspaceForClient(updated), delivered, deliveryError });
      return;
    }

    // Research a social link (or pasted bio/text) and auto-fill business profile, services, FAQs & KB
    if (pathname === '/api/channels/research' && req.method === 'POST') {
      const auth = await needAuth(req, res); if (!auth) return;
      if (!consumeLimit(`research:${ip}:${auth.workspace.publicId}`, 15, 10 * 60 * 1000)) {
        json(res, 429, { error: 'Demasiadas investigaciones seguidas. Esperá unos minutos.' });
        return;
      }
      const body = await bodyJson(req);
      const rawUrl = cleanString(body.url, 400);
      const manualText = cleanString(body.manualText, 120000);
      const reqChannel = ['whatsapp', 'instagram', 'messenger'].includes(body.channelKey) ? body.channelKey : '';
      const overwriteExisting = Boolean(body.overwriteExisting);
      const { url, detectedChannel, extractedPhone } = normalizeSocialInput(rawUrl, reqChannel);

      if (!url && manualText.length < 15) {
        json(res, 400, { error: 'Ingresá un enlace de red social/web (o @usuario) o pegá información de tu negocio.' });
        return;
      }

      const channelKey = ['whatsapp', 'instagram', 'messenger'].includes(detectedChannel) ? detectedChannel : reqChannel;
      const channelLabel = channelKey === 'whatsapp' ? 'WhatsApp Business' : channelKey === 'instagram' ? 'Instagram' : channelKey === 'messenger' ? 'Facebook' : 'Sitio web';
      const collectedParts = [];
      let sourceTitle = `${channelLabel} · Perfil investigado`;
      let finalUrl = url;
      let metaExtractedBiz = {};

      if (manualText.length >= 15) {
        collectedParts.push(manualText);
      }

      // 1. If business already has a Meta token for this channel, pull official profile + posts
      if (channelKey && decryptSecret(auth.workspace.business.channels?.[channelKey]?.accessToken)) {
        const metaSync = await fetchMetaSocialKnowledge(channelKey, decryptedChannelConfig(auth.workspace, channelKey));
        if (metaSync.ok && metaSync.text) {
          sourceTitle = metaSync.title || sourceTitle;
          collectedParts.push(metaSync.text);
          metaExtractedBiz = metaSync.extractedBiz || {};
        }
      }

      // 2. Fetch the public URL (multi-page crawl for websites, OpenGraph/JSON-LD + 1 linked bio website if found)
      let urlError = '';
      let pagesCrawled = 0;
      if (url && !/^https?:\/\/wa\.me\//i.test(url)) {
        try {
          const page = await fetchWebsiteKnowledge(url, { maxSubpages: 4 });
          pagesCrawled = page.pagesCrawled || 1;
          sourceTitle = page.title ? `${channelLabel} · ${page.title}` : sourceTitle;
          finalUrl = page.url || url;
          if (page.rawText) collectedParts.push(page.rawText);
          if (Array.isArray(page.discoveredLinks) && page.discoveredLinks[0]) {
            try {
              const linked = await fetchWebsiteKnowledge(page.discoveredLinks[0], { maxSubpages: 2 });
              if (linked.rawText) {
                pagesCrawled += linked.pagesCrawled || 1;
                collectedParts.push(`Sitio vinculado (${linked.url}):\n${linked.rawText.slice(0, 7000)}`);
              }
            } catch {}
          }
        } catch (err) {
          urlError = err.message || 'No se pudo leer la página pública.';
        }
      }

      const combinedText = collectedParts.join('\n\n').trim();
      if (!combinedText && !extractedPhone) {
        json(res, 400, {
          error: urlError || 'No pudimos leer contenido público de ese enlace. Probá pegar tu Linktree/sitio web, conectar tu token de Meta, o pegar tu biografía acá abajo para autocompletar igual.'
        });
        return;
      }

      // 3. Extract structured profile, services and FAQs with AI + regex fallback
      const extracted = await extractBusinessProfileFromText(
        combinedText,
        finalUrl,
        auth.workspace.business,
        { phone: extractedPhone || metaExtractedBiz.phone || '' }
      );

      const fieldLabels = {
        name: 'Nombre',
        industry: 'Rubro',
        about: 'Descripción',
        address: 'Dirección',
        hours: 'Horarios',
        phone: 'Teléfono',
        email: 'Correo',
        payments: 'Medios de pago',
        greeting: 'Saludo inicial'
      };
      const filledFields = [];
      const mergedBiz = { ...metaExtractedBiz, ...(extracted.business || {}) };
      if (extractedPhone && !mergedBiz.phone) mergedBiz.phone = extractedPhone;

      for (const key of ['industry', 'about', 'address', 'hours', 'phone', 'email', 'payments', 'greeting']) {
        const val = cleanString(mergedBiz[key], key === 'about' ? 2000 : 500);
        if (!val) continue;
        if (overwriteExisting || !auth.workspace.business[key]) {
          auth.workspace.business[key] = val;
          filledFields.push(fieldLabels[key]);
        }
      }
      if (overwriteExisting && cleanString(mergedBiz.name, 120)) {
        auth.workspace.business.name = cleanString(mergedBiz.name, 120);
        filledFields.unshift(fieldLabels.name);
      }

      // 4. Add newly discovered services (without duplicates)
      const existingServiceNames = new Set((auth.workspace.services || []).map(s => s.name.toLowerCase()));
      let addedServices = 0;
      for (const s of (extracted.services || [])) {
        if (!s.name || existingServiceNames.has(s.name.toLowerCase())) continue;
        auth.workspace.services.unshift({
          id: `s-${crypto.randomUUID().slice(0, 8)}`,
          name: s.name,
          description: s.description || 'Servicio detectado desde tu red social.',
          price: Number(s.price || 0),
          duration: Number(s.duration || 0),
          active: true
        });
        existingServiceNames.add(s.name.toLowerCase());
        addedServices += 1;
      }

      // 5. Add newly discovered FAQs (without duplicates)
      const existingFaqQs = new Set((auth.workspace.faqs || []).map(f => f.question.toLowerCase()));
      let addedFaqs = 0;
      for (const f of (extracted.faqs || [])) {
        if (!f.question || !f.answer || existingFaqQs.has(f.question.toLowerCase())) continue;
        auth.workspace.faqs.unshift({
          id: `f-${crypto.randomUUID().slice(0, 8)}`,
          question: f.question,
          answer: f.answer,
          category: f.category || channelLabel
        });
        existingFaqQs.add(f.question.toLowerCase());
        addedFaqs += 1;
      }

      // 6. Save extracted content into Knowledge Base so the AI answers detailed questions too
      let chunksIndexed = 0;
      const nowIso = new Date().toISOString();
      if (combinedText) {
        const chunks = chunkText(combinedText);
        chunksIndexed = chunks.length;
        if (chunks.length) {
          const isSocial = ['whatsapp', 'instagram', 'messenger'].includes(channelKey);
          const source = {
            id: isSocial ? `social-${channelKey}` : `src-${crypto.randomUUID().slice(0, 8)}`,
            type: isSocial ? 'social' : 'url',
            platform: isSocial ? channelKey : '',
            title: cleanString(sourceTitle, 160),
            url: finalUrl,
            chunks,
            charCount: combinedText.length,
            updatedAt: nowIso
          };
          if (isSocial) {
            auth.workspace.knowledgeSources = (auth.workspace.knowledgeSources || []).filter(s => !(s.type === 'social' && s.platform === channelKey));
          } else if (finalUrl) {
            auth.workspace.knowledgeSources = (auth.workspace.knowledgeSources || []).filter(s => s.url !== finalUrl);
          }
          auth.workspace.knowledgeSources.unshift(source);
        }
      }

      if (['whatsapp', 'instagram', 'messenger'].includes(channelKey)) {
        const prevCh = auth.workspace.business.channels?.[channelKey] || {};
        auth.workspace.business.channels[channelKey] = {
          ...prevCh,
          profileUrl: finalUrl || prevCh.profileUrl || '',
          lastSyncedAt: nowIso
        };
      } else if (finalUrl) {
        auth.workspace.business.websiteUrl = finalUrl;
      }

      const updated = cleanWorkspace(auth.workspace, auth.workspace);
      await storage.saveBusiness(auth.user.businessId, updated);
      json(res, 200, {
        ok: true,
        usedAi: extracted.usedAi,
        detectedChannel: channelKey || 'web',
        summary: { filledFields, addedServices, addedFaqs, chunksIndexed, pagesCrawled, sourceTitle },
        workspace: sanitizeWorkspaceForClient(updated)
      });
      return;
    }

    // Verify Meta Channel Connection (WhatsApp / Instagram / Messenger)
    if (pathname === '/api/channels/verify' && req.method === 'POST') {
      const auth = await needAuth(req, res); if (!auth) return;
      const body = await bodyJson(req);
      const channelKey = ['whatsapp', 'instagram', 'messenger'].includes(body.channelKey) ? body.channelKey : '';
      if (!channelKey) { json(res, 400, { ok: false, error: 'Canal no válido.' }); return; }
      const saved = auth.workspace.business.channels?.[channelKey] || {};
      const incomingToken = body.accessToken !== undefined ? cleanString(body.accessToken, 500) : '';
      const plainToken = incomingToken || decryptSecret(saved.accessToken);
      const configToTest = {
        ...saved,
        phoneNumberId: body.phoneNumberId !== undefined ? cleanString(body.phoneNumberId, 80) : saved.phoneNumberId,
        accountId: body.accountId !== undefined ? cleanString(body.accountId, 80) : saved.accountId,
        pageId: body.pageId !== undefined ? cleanString(body.pageId, 80) : saved.pageId,
        accessToken: plainToken
      };
      const result = await verifyMetaChannelConnection(channelKey, configToTest);
      if (!result.ok) { json(res, 400, result); return; }
      auth.workspace.business.channels[channelKey] = {
        ...saved,
        phoneNumberId: configToTest.phoneNumberId,
        accountId: configToTest.accountId,
        pageId: configToTest.pageId,
        accessToken: keepOrEncryptSecret(incomingToken, saved.accessToken, 1200),
        verifiedName: result.accountName
      };
      const updated = cleanWorkspace(auth.workspace, auth.workspace);
      await storage.saveBusiness(auth.user.businessId, updated);
      json(res, 200, { ok: true, accountName: result.accountName, detail: result.detail, workspace: sanitizeWorkspaceForClient(updated) });
      return;
    }

    // Sync Social Network info into AI Knowledge Base (Meta Graph API / Public URL / Manual Bio+Posts)
    if (pathname === '/api/channels/sync' && req.method === 'POST') {
      const auth = await needAuth(req, res); if (!auth) return;
      if (!consumeLimit(`sync:${ip}:${auth.workspace.publicId}`, 20, 10 * 60 * 1000)) {
        json(res, 429, { error: 'Demasiadas sincronizaciones seguidas. Esperá unos minutos.' });
        return;
      }
      const body = await bodyJson(req);
      const channelKey = ['whatsapp', 'instagram', 'messenger'].includes(body.channelKey) ? body.channelKey : '';
      if (!channelKey) { json(res, 400, { error: 'Elegí una red social válida (whatsapp, instagram o messenger).' }); return; }
      const channelLabel = channelKey === 'whatsapp' ? 'WhatsApp Business' : channelKey === 'instagram' ? 'Instagram' : 'Facebook';
      const saved = auth.workspace.business.channels?.[channelKey] || {};
      const manualText = cleanString(body.manualText, 120000);
      const profileUrl = cleanString(body.profileUrl, 300) || saved.profileUrl || '';
      const mode = cleanString(body.mode, 20) || 'auto';
      const fillBusinessFields = body.fillBusinessFields !== false;

      let title = '';
      let text = '';
      let url = profileUrl;
      let extractedBiz = {};
      let methodUsed = '';

      try {
        if (manualText.length >= 15) {
          title = `${channelLabel} · Información cargada`;
          text = manualText;
          methodUsed = 'manual';
        } else if (mode !== 'url' && decryptSecret(saved.accessToken)) {
          const synced = await fetchMetaSocialKnowledge(channelKey, decryptedChannelConfig(auth.workspace, channelKey));
          if (!synced.ok) {
            json(res, 400, { error: `Meta devolvió error al leer ${channelLabel}: ${synced.error}` });
            return;
          }
          title = synced.title;
          text = synced.text;
          extractedBiz = synced.extractedBiz || {};
          methodUsed = 'meta-api';
        } else if (profileUrl) {
          const normalizedUrl = /^https?:\/\//i.test(profileUrl) ? profileUrl : `https://${profileUrl}`;
          const imported = await fetchUrlKnowledge(normalizedUrl);
          title = `${channelLabel} · ${imported.title}`;
          text = imported.chunks.join('\n\n');
          url = imported.url;
          methodUsed = 'public-url';
        } else {
          json(res, 400, { error: `Para leer ${channelLabel}, conectá tu Access Token, pegá el enlace público/Linktree o pegá el texto de tu perfil y publicaciones.` });
          return;
        }
      } catch (error) {
        json(res, 400, { error: error.message || `No se pudo leer información de ${channelLabel}.` });
        return;
      }

      const chunks = chunkText(text);
      if (!chunks.length) {
        json(res, 400, { error: `No se encontró texto útil para indexar desde ${channelLabel}.` });
        return;
      }

      const nowIso = new Date().toISOString();
      const source = {
        id: `social-${channelKey}`,
        type: 'social',
        platform: channelKey,
        title,
        url,
        chunks,
        charCount: text.length,
        updatedAt: nowIso
      };

      auth.workspace.knowledgeSources = (auth.workspace.knowledgeSources || []).filter(s => !(s.type === 'social' && s.platform === channelKey));
      auth.workspace.knowledgeSources.unshift(source);

      const filledFields = [];
      if (fillBusinessFields && extractedBiz) {
        for (const fieldName of ['about', 'address', 'phone', 'email', 'hours']) {
          if (extractedBiz[fieldName] && !auth.workspace.business[fieldName]) {
            auth.workspace.business[fieldName] = cleanString(extractedBiz[fieldName], 1000);
            filledFields.push(fieldName);
          }
        }
      }

      auth.workspace.business.channels[channelKey] = {
        ...saved,
        profileUrl: url || saved.profileUrl || '',
        lastSyncedAt: nowIso
      };

      const updated = cleanWorkspace(auth.workspace, auth.workspace);
      await storage.saveBusiness(auth.user.businessId, updated);
      json(res, 200, { ok: true, methodUsed, source, filledFields, workspace: sanitizeWorkspaceForClient(updated) });
      return;
    }

    // Simulate incoming social message (WhatsApp / Instagram / Messenger) from panel
    if (pathname === '/api/channels/test' && req.method === 'POST') {
      const auth = await needAuth(req, res); if (!auth) return;
      const body = await bodyJson(req);
      const channelKey = ['whatsapp', 'instagram', 'messenger'].includes(body.channelKey) ? body.channelKey : 'whatsapp';
      const channelLabel = channelKey === 'whatsapp' ? 'WhatsApp' : channelKey === 'instagram' ? 'Instagram' : 'Messenger';
      const message = cleanString(body.message, 2000);
      const senderName = cleanString(body.senderName, 80) || `Cliente ${channelLabel}`;
      if (!message) { json(res, 400, { error: 'Escribí un mensaje de prueba.' }); return; }

      const convId = `sim_${channelKey}`;
      const existing = auth.workspace.conversations.find(c => c.id === convId);
      const history = existing?.messages.slice(-10) || [];
      let reply = null;
      if (existing?.botPaused) {
        const conv = appendConversation(auth.workspace, convId, senderName, channelLabel, message, null, 'humano', { channelKey, externalUserId: '', ...detectTopicAndSentiment(message) });
        conv.status = 'Pendiente';
        conv.needsHuman = true;
      } else {
        reply = await generateReply(message, auth.workspace, history);
        const conv = appendConversation(auth.workspace, convId, senderName, channelLabel, message, reply.answer, reply.mode, { channelKey, externalUserId: '', ...reply });
        if (reply.handoff) { conv.botPaused = true; conv.needsHuman = true; conv.status = 'Pendiente'; }
      }
      auth.workspace.selectedConversation = convId;
      const updated = cleanWorkspace(auth.workspace, auth.workspace);
      await storage.saveBusiness(auth.user.businessId, updated);
      json(res, 200, { workspace: sanitizeWorkspaceForClient(updated), reply });
      return;
    }

    // Meta Unified Webhook Verification (WhatsApp / Instagram / Messenger)
    const metaWebhook = pathname.match(/^\/api\/webhooks\/meta\/([a-f0-9]{36})$/);
    if (metaWebhook && req.method === 'GET') {
      const record = await storage.getBusinessByPublicId(metaWebhook[1]);
      if (!record) { res.writeHead(404); res.end('Not found'); return; }
      const workspace = cleanWorkspace(record.workspace, record.workspace);
      const url = new URL(req.url, `http://${host}`);
      const mode = url.searchParams.get('hub.mode');
      const token = url.searchParams.get('hub.verify_token');
      const challenge = url.searchParams.get('hub.challenge') || '';
      const expected = workspace.business.channels?.metaVerifyToken || process.env.META_WEBHOOK_VERIFY_TOKEN || '';
      if (mode === 'subscribe' && expected && safeEqual(token, expected)) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(challenge);
        return;
      }
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden');
      return;
    }

    // Meta Unified Webhook Receiver (WhatsApp / Instagram / Messenger)
    if (metaWebhook && req.method === 'POST') {
      if (!consumeLimit(`webhook:${ip}:${metaWebhook[1]}`, 120, 60 * 1000)) {
        json(res, 429, { error: 'Demasiados webhooks por minuto.' });
        return;
      }
      const record = await storage.getBusinessByPublicId(metaWebhook[1]);
      if (!record) { json(res, 404, { error: 'Asistente no encontrado.' }); return; }
      const workspace = cleanWorkspace(record.workspace, record.workspace);
      const { raw, json: body } = await bodyRawAndJson(req);
      const appSecret = decryptSecret(workspace.business.channels?.metaAppSecret) || process.env.META_APP_SECRET || '';
      const isProd = Boolean(process.env.VERCEL || process.env.NODE_ENV === 'production');
      if (isProd && !appSecret) {
        json(res, 403, { error: 'Configurá Meta App Secret (o META_APP_SECRET) para aceptar webhooks en producción.' });
        return;
      }
      if (appSecret && !verifyMetaSignature(raw, req.headers['x-hub-signature-256'], appSecret)) {
        json(res, 403, { error: 'Firma Meta inválida.' });
        return;
      }

      const events = parseMetaWebhookPayload(body);
      let processed = 0;
      let outboundErrors = [];

      for (const ev of events) {
        const channelConfig = workspace.business.channels?.[ev.channelKey];
        if (!channelConfig?.enabled || !workspace.business.enabled) continue;

        const convId = `meta_${ev.channelKey}_${ev.externalUserId}`;
        const existing = workspace.conversations.find(c => c.id === convId);
        if (existing?.processedIds?.includes(ev.messageId)) continue;

        if (existing?.botPaused) {
          const meta = detectTopicAndSentiment(ev.text);
          const conv = appendConversation(workspace, convId, ev.senderName, ev.channelLabel, ev.text, null, 'humano', {
            channelKey: ev.channelKey,
            externalUserId: ev.externalUserId,
            ...meta
          });
          conv.processedIds = [...(conv.processedIds || []), ev.messageId].slice(-60);
          conv.status = 'Pendiente';
          conv.needsHuman = true;
          processed += 1;
          continue;
        }

        const history = existing?.messages.slice(-10) || [];
        const reply = await generateReply(ev.text, workspace, history);
        const conv = appendConversation(workspace, convId, ev.senderName, ev.channelLabel, ev.text, reply.answer, reply.mode, {
          channelKey: ev.channelKey,
          externalUserId: ev.externalUserId,
          ...reply
        });
        conv.processedIds = [...(conv.processedIds || []), ev.messageId].slice(-60);
        if (reply.handoff) {
          conv.botPaused = true;
          conv.needsHuman = true;
          conv.status = 'Pendiente';
        } else {
          conv.status = 'Abierta';
        }

        const effectiveConfig = {
          ...decryptedChannelConfig(workspace, ev.channelKey),
          phoneNumberId: channelConfig.phoneNumberId || ev.recipientMetaId,
          accountId: channelConfig.accountId || ev.recipientMetaId,
          pageId: channelConfig.pageId || ev.recipientMetaId
        };
        const sent = await sendMetaMessage({
          channelKey: ev.channelKey,
          channelConfig: effectiveConfig,
          recipientId: ev.externalUserId,
          text: reply.answer
        });
        if (!sent.ok) outboundErrors.push(`${ev.channelLabel}: ${sent.error}`);
        processed += 1;
      }

      if (processed > 0) {
        const updated = cleanWorkspace(workspace, workspace);
        await storage.saveBusiness(record.businessId, updated);
      }
      json(res, 200, { ok: true, processed, outboundErrors });
      return;
    }

    // Sandbox Chat
    if (pathname === '/api/chat' && req.method === 'POST') {
      const auth = await needAuth(req, res); if (!auth) return;
      if (!consumeLimit(`chat:${ip}:${auth.workspace.publicId}`, 30, 60 * 1000)) {
        json(res, 429, { error: 'Alcanzaste el límite de pruebas por minuto.' });
        return;
      }
      const body = await bodyJson(req);
      const message = cleanString(body.message, 2000);
      if (!message) { json(res, 400, { error: 'Escribí una consulta.' }); return; }
      const history = auth.workspace.sandboxMessages.slice(-10);
      const reply = await generateReply(message, auth.workspace, history);
      auth.workspace.sandboxMessages.push({ from: 'user', text: message });
      auth.workspace.sandboxMessages.push({ from: 'assistant', text: reply.answer, mode: reply.mode });
      auth.workspace.sandboxMessages = auth.workspace.sandboxMessages.slice(-100);
      const conv = appendConversation(auth.workspace, 'sandbox', 'Visitante de prueba', 'Prueba local', message, reply.answer, reply.mode, reply);
      if (reply.handoff) { conv.needsHuman = true; conv.status = 'Pendiente'; }
      auth.workspace.selectedConversation = 'sandbox';
      const updated = cleanWorkspace(auth.workspace, auth.workspace);
      await storage.saveBusiness(auth.user.businessId, updated);
      json(res, 200, { answer: reply.answer, mode: reply.mode, handoff: reply.handoff, sourcesUsed: reply.sourcesUsed || [], workspace: sanitizeWorkspaceForClient(updated) });
      return;
    }

    // Public Widget Config
    const publicConfig = pathname.match(/^\/api\/public\/([a-f0-9]{36})\/config$/);
    if (publicConfig && req.method === 'GET') {
      const record = await storage.getBusinessByPublicId(publicConfig[1]);
      if (!record) { json(res, 404, { error: 'Asistente no encontrado.' }); return; }
      const workspace = cleanWorkspace(record.workspace, record.workspace);
      if (!isAllowedWidgetDomain(req, workspace)) {
        json(res, 403, { error: 'Dominio no autorizado para este widget.' });
        return;
      }
      const b = workspace.business;
      json(res, 200, {
        enabled: b.enabled,
        publicId: workspace.publicId,
        businessName: b.name,
        assistantName: b.assistantName,
        greeting: b.greeting,
        proactiveMessage: b.proactiveMessage,
        widgetPosition: b.widgetPosition,
        readHostPage: b.readHostPage !== false,
        suggestions: b.suggestions || [],
        color: /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#348365'
      });
      return;
    }

    // Public Widget Chat (respects botPaused & triggers human handoff)
    const publicChat = pathname.match(/^\/api\/public\/([a-f0-9]{36})\/chat$/);
    if (publicChat && req.method === 'POST') {
      if (!consumeLimit(`widget:${ip}:${publicChat[1]}`, 25, 60 * 1000)) {
        json(res, 429, { error: 'Esperá un momento antes de enviar otra consulta.' });
        return;
      }
      const record = await storage.getBusinessByPublicId(publicChat[1]);
      const workspace = record && cleanWorkspace(record.workspace, record.workspace);
      if (!workspace || !workspace.business.enabled) {
        json(res, 404, { error: 'Este asistente no está disponible.' });
        return;
      }
      if (!isAllowedWidgetDomain(req, workspace)) {
        json(res, 403, { error: 'Dominio no autorizado para este widget.' });
        return;
      }
      const body = await bodyJson(req);
      const message = cleanString(body.message, 2000);
      const visitorId = cleanString(body.visitorId, 80);
      if (!message || !/^[a-zA-Z0-9-]{8,80}$/.test(visitorId)) {
        json(res, 400, { error: 'Consulta no válida.' });
        return;
      }
      const conversationId = `widget_${visitorId}`;
      const existing = workspace.conversations.find(c => c.id === conversationId && c.channel === 'Widget web');

      // If a human agent took over (botPaused), store message without AI interrupting
      if (existing?.botPaused) {
        const meta = detectTopicAndSentiment(message);
        const conversation = appendConversation(workspace, conversationId, 'Visitante web', 'Widget web', message, null, 'humano', meta);
        conversation.status = 'Pendiente';
        conversation.needsHuman = true;
        const updated = cleanWorkspace(workspace, workspace);
        await storage.saveBusiness(record.businessId, updated);
        json(res, 200, {
          answer: null,
          mode: 'humano',
          botPaused: true,
          conversationId,
          cursor: conversation.messages.length
        });
        return;
      }

      const history = existing?.messages.slice(-10) || [];
      const rawCtx = body.pageContext && typeof body.pageContext === 'object' ? body.pageContext : null;
      const pageContext = rawCtx
        ? {
            url: cleanString(rawCtx.url, 300),
            title: cleanString(rawCtx.title, 180),
            text: cleanString(rawCtx.text, 2500)
          }
        : null;
      const reply = await generateReply(message, workspace, history, { pageContext });
      const conversation = appendConversation(workspace, conversationId, 'Visitante web', 'Widget web', message, reply.answer, reply.mode, reply);
      if (reply.handoff) {
        conversation.botPaused = true;
        conversation.needsHuman = true;
        conversation.status = 'Pendiente';
      } else {
        conversation.status = 'Abierta';
      }
      const updated = cleanWorkspace(workspace, workspace);
      await storage.saveBusiness(record.businessId, updated);
      json(res, 200, {
        answer: reply.answer,
        mode: reply.mode,
        botPaused: conversation.botPaused,
        handoff: reply.handoff,
        conversationId,
        cursor: conversation.messages.length
      });
      return;
    }

    // Explicit Human Handoff Button from Widget
    const publicHandoff = pathname.match(/^\/api\/public\/([a-f0-9]{36})\/handoff$/);
    if (publicHandoff && req.method === 'POST') {
      if (!consumeLimit(`handoff:${ip}:${publicHandoff[1]}`, 10, 10 * 60 * 1000)) {
        json(res, 429, { error: 'Ya recibimos tu solicitud de atención humana.' });
        return;
      }
      const record = await storage.getBusinessByPublicId(publicHandoff[1]);
      const workspace = record && cleanWorkspace(record.workspace, record.workspace);
      if (!workspace || !workspace.business.enabled) { json(res, 404, { error: 'Este asistente no está disponible.' }); return; }
      if (!isAllowedWidgetDomain(req, workspace)) { json(res, 403, { error: 'Dominio no autorizado para este widget.' }); return; }
      const body = await bodyJson(req);
      const visitorId = cleanString(body.visitorId, 80);
      if (!/^[a-zA-Z0-9-]{8,80}$/.test(visitorId)) { json(res, 400, { error: 'Visitante no válido.' }); return; }
      const b = workspace.business;
      const notice = b.handoffMessage || `Ya derivé tu consulta al equipo de ${b.name}. Un asesor te responderá por este chat pronto.`;
      const conversationId = `widget_${visitorId}`;
      const conversation = appendConversation(workspace, conversationId, 'Visitante web', 'Widget web', 'Solicitó hablar con una persona', notice, 'derivacion', { topic: 'Derivación a humano', sentiment: 'Neutral' });
      conversation.botPaused = true;
      conversation.needsHuman = true;
      conversation.status = 'Pendiente';
      const updated = cleanWorkspace(workspace, workspace);
      await storage.saveBusiness(record.businessId, updated);
      json(res, 200, { answer: notice, botPaused: true, cursor: conversation.messages.length });
      return;
    }

    // Public Widget Poll & Full History
    const publicPoll = pathname.match(/^\/api\/public\/([a-f0-9]{36})\/conversations\/([a-zA-Z0-9-]{8,80})\/messages$/);
    if (publicPoll && req.method === 'GET') {
      if (!consumeLimit(`poll:${ip}:${publicPoll[1]}`, 180, 10 * 60 * 1000)) {
        json(res, 429, { error: 'Esperá un momento antes de volver a consultar.' });
        return;
      }
      const record = await storage.getBusinessByPublicId(publicPoll[1]);
      const workspace = record && cleanWorkspace(record.workspace, record.workspace);
      const conversation = workspace?.conversations.find(c => c.id === `widget_${publicPoll[2]}` && c.channel === 'Widget web');
      if (!conversation) { json(res, 404, { error: 'Conversación no encontrada.' }); return; }
      const url = new URL(req.url, `http://${host}`);
      const all = url.searchParams.get('all') === '1';
      const after = Math.max(0, Number(url.searchParams.get('after')) || 0);
      const messages = all
        ? conversation.messages.map(m => ({ from: m.from, text: m.text, time: m.time, mode: m.mode || '' }))
        : conversation.messages.slice(after).filter(m => m.from === 'human').map(m => ({ from: 'human', text: m.text, time: m.time }));
      json(res, 200, {
        messages,
        cursor: conversation.messages.length,
        botPaused: Boolean(conversation.botPaused),
        status: conversation.status,
        rating: conversation.rating || null
      });
      return;
    }

    // Public CSAT Feedback
    const publicFeedback = pathname.match(/^\/api\/public\/([a-f0-9]{36})\/feedback$/);
    if (publicFeedback && req.method === 'POST') {
      if (!consumeLimit(`fb:${ip}:${publicFeedback[1]}`, 15, 60 * 60 * 1000)) {
        json(res, 429, { error: 'Demasiadas calificaciones seguidas.' });
        return;
      }
      const record = await storage.getBusinessByPublicId(publicFeedback[1]);
      const workspace = record && cleanWorkspace(record.workspace, record.workspace);
      if (!workspace) { json(res, 404, { error: 'Asistente no encontrado.' }); return; }
      if (!isAllowedWidgetDomain(req, workspace)) { json(res, 403, { error: 'Dominio no autorizado para este widget.' }); return; }
      const body = await bodyJson(req);
      const visitorId = cleanString(body.visitorId, 80);
      const rating = Number(body.rating);
      const comment = cleanString(body.comment, 500);
      if (!/^[a-zA-Z0-9-]{8,80}$/.test(visitorId) || !Number.isInteger(rating) || rating < 1 || rating > 5) {
        json(res, 400, { error: 'Calificación no válida (debe ser de 1 a 5).' });
        return;
      }
      const conversation = workspace.conversations.find(c => c.id === `widget_${visitorId}` && c.channel === 'Widget web');
      if (!conversation) { json(res, 404, { error: 'Conversación no encontrada.' }); return; }
      conversation.rating = rating;
      conversation.ratingComment = comment;
      if (rating >= 4) conversation.sentiment = 'Positivo';
      else if (rating <= 2) conversation.sentiment = 'Urgente';
      const updated = cleanWorkspace(workspace, workspace);
      await storage.saveBusiness(record.businessId, updated);
      json(res, 200, { ok: true, rating });
      return;
    }

    // Public Lead Capture
    const publicLead = pathname.match(/^\/api\/public\/([a-f0-9]{36})\/leads$/);
    if (publicLead && req.method === 'POST') {
      if (!consumeLimit(`lead:${ip}:${publicLead[1]}`, 8, 60 * 60 * 1000)) {
        json(res, 429, { error: 'Por ahora no podemos recibir más solicitudes. Probá más tarde.' });
        return;
      }
      const record = await storage.getBusinessByPublicId(publicLead[1]);
      const workspace = record && cleanWorkspace(record.workspace, record.workspace);
      if (!workspace || !workspace.business.enabled) { json(res, 404, { error: 'Este asistente no está disponible.' }); return; }
      if (!isAllowedWidgetDomain(req, workspace)) { json(res, 403, { error: 'Dominio no autorizado para este widget.' }); return; }
      const body = await bodyJson(req);
      const name = cleanString(body.name, 120);
      const phone = cleanString(body.phone, 100);
      const email = cleanString(body.email, 200);
      const need = cleanString(body.need, 1000);
      if (name.length < 2 || (!phone && !email) || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
        json(res, 400, { error: 'Ingresá tu nombre y al menos un teléfono o correo válido.' });
        return;
      }
      workspace.leads.unshift({
        id: `lead-${crypto.randomUUID()}`,
        name,
        phone,
        email,
        need,
        source: 'Widget web',
        createdAt: new Date().toISOString(),
        status: 'Nuevo'
      });
      workspace.leads = workspace.leads.slice(0, 5000);
      const updated = cleanWorkspace(workspace, workspace);
      await storage.saveBusiness(record.businessId, updated);
      json(res, 201, { ok: true });
      return;
    }

    // Demo page with embedded live widget
    const demoRoute = pathname.match(/^\/demo(?:\/([a-f0-9]{36}))?$/);
    if (demoRoute && req.method === 'GET') {
      let workspace = null;
      if (demoRoute[1]) {
        const rec = await storage.getBusinessByPublicId(demoRoute[1]);
        workspace = rec && cleanWorkspace(rec.workspace, rec.workspace);
      } else {
        const auth = await findAuth(req);
        workspace = auth?.workspace || null;
      }
      if (!workspace) {
        res.writeHead(302, { Location: '/' });
        res.end();
        return;
      }
      serveDemoPage(res, workspace);
      return;
    }

    if (pathname === '/widget.js' && req.method === 'GET') { serveStatic(req, res, '/widget.js'); return; }
    if (pathname.startsWith('/api/')) { json(res, 404, { error: 'Endpoint no encontrado.' }); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { json(res, 405, { error: 'Método no permitido.' }); return; }
    serveStatic(req, res, pathname);
  } catch (error) {
    console.error('Request failed:', error.stack || error.message);
    json(res, error.status || 500, { error: error.status ? error.message : 'Ocurrió un error interno. Revisá los registros del servidor.' });
  }
}

if (require.main === module) {
  const server = http.createServer(handleRequest);
  server.listen(PORT, HOST, () => {
    const ai = getAiStatus();
    console.log(`Nexo está disponible en http://${HOST}:${PORT}`);
    console.log(`Almacenamiento: ${storage.mode === 'supabase' ? 'Supabase (PostgreSQL)' : `Archivo local (${storage.mode})`}`);
    console.log(ai.configured ? `IA configurada: ${ai.provider} (${ai.model}).` : 'IA en modo conocimiento (cargá OPENAI_API_KEY, GEMINI_API_KEY o AI_BASE_URL en .env para activarla).');
  });
}

module.exports = { handleRequest };
