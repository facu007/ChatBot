const crypto = require('node:crypto');

const DEFAULT_GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v21.0';

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (!bufA.length || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyMetaSignature(rawBody, signatureHeader, appSecret) {
  if (!appSecret) return true;
  if (!signatureHeader || !String(signatureHeader).startsWith('sha256=')) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return safeEqual(expected, String(signatureHeader).trim());
}

function parseMetaWebhookPayload(payload) {
  if (!payload || typeof payload !== 'object') return [];
  const obj = payload.object;
  const entries = Array.isArray(payload.entry) ? payload.entry : [];
  const events = [];

  if (obj === 'whatsapp_business_account') {
    for (const entry of entries) {
      for (const change of (Array.isArray(entry?.changes) ? entry.changes : [])) {
        const val = change?.value;
        if (!val || !Array.isArray(val.messages)) continue;
        const contacts = Array.isArray(val.contacts) ? val.contacts : [];
        const phoneNumberId = String(val.metadata?.phone_number_id || '');
        for (const msg of val.messages) {
          const from = String(msg?.from || '').trim();
          const messageId = String(msg?.id || '').trim();
          if (!from || !messageId) continue;

          let text = '';
          if (msg.type === 'text') text = String(msg.text?.body || '').trim();
          else if (msg.type === 'button') text = String(msg.button?.text || '').trim();
          else if (msg.type === 'interactive') {
            text = String(msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title || '').trim();
          }
          if (!text) continue;

          const contact = contacts.find(c => c?.wa_id === from);
          const name = String(contact?.profile?.name || `WhatsApp ${from.slice(-4)}`).trim();
          events.push({
            channelKey: 'whatsapp',
            channelLabel: 'WhatsApp',
            externalUserId: from,
            senderName: name,
            messageId,
            text,
            recipientMetaId: phoneNumberId
          });
        }
      }
    }
    return events;
  }

  if (obj === 'instagram' || obj === 'page') {
    const isIg = obj === 'instagram';
    for (const entry of entries) {
      for (const ev of (Array.isArray(entry?.messaging) ? entry.messaging : [])) {
        if (!ev || ev.delivery || ev.read || ev.reaction || ev.message_edit) continue;
        if (ev.message?.is_echo) continue;
        const senderId = String(ev.sender?.id || '').trim();
        const recipientId = String(ev.recipient?.id || entry?.id || '').trim();
        if (!senderId) continue;

        let text = '';
        let messageId = '';
        if (ev.message) {
          text = String(ev.message.text || '').trim();
          messageId = String(ev.message.mid || '').trim();
        } else if (ev.postback) {
          text = String(ev.postback.title || ev.postback.payload || '').trim();
          messageId = String(ev.postback.mid || `pb-${ev.timestamp || Date.now()}`).trim();
        }
        if (!text || !messageId) continue;

        events.push({
          channelKey: isIg ? 'instagram' : 'messenger',
          channelLabel: isIg ? 'Instagram' : 'Messenger',
          externalUserId: senderId,
          senderName: `${isIg ? 'Instagram' : 'Messenger'} ${senderId.slice(-4)}`,
          messageId,
          text,
          recipientMetaId: recipientId
        });
      }
    }
    return events;
  }

  return events;
}

function splitForChannel(text, maxLen) {
  const clean = String(text || '').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const parts = [];
  let rest = clean;
  while (rest.length > maxLen) {
    let cut = rest.lastIndexOf('\n', maxLen);
    if (cut < Math.floor(maxLen * 0.5)) cut = rest.lastIndexOf(' ', maxLen);
    if (cut < Math.floor(maxLen * 0.5)) cut = maxLen;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

async function sendMetaMessage({ channelKey, channelConfig, recipientId, text }) {
  const accessToken = String(channelConfig?.accessToken || '').trim();
  if (!accessToken) {
    return { ok: false, error: `Falta configurar el Access Token de ${channelKey}.` };
  }
  if (!recipientId) {
    return { ok: false, error: 'Falta el identificador del destinatario.' };
  }

  const version = DEFAULT_GRAPH_VERSION;
  const maxLen = channelKey === 'whatsapp' ? 4000 : channelKey === 'instagram' ? 950 : 1900;
  const chunks = splitForChannel(text, maxLen);
  if (!chunks.length) return { ok: false, error: 'El mensaje está vacío.' };

  let url = '';
  if (channelKey === 'whatsapp') {
    const phoneId = String(channelConfig.phoneNumberId || '').trim();
    if (!phoneId) return { ok: false, error: 'Falta el Phone Number ID de WhatsApp.' };
    url = `https://graph.facebook.com/${version}/${encodeURIComponent(phoneId)}/messages`;
  } else if (channelKey === 'instagram') {
    const igId = String(channelConfig.accountId || 'me').trim();
    url = `https://graph.facebook.com/${version}/${encodeURIComponent(igId)}/messages`;
  } else if (channelKey === 'messenger') {
    const pageId = String(channelConfig.pageId || 'me').trim();
    url = `https://graph.facebook.com/${version}/${encodeURIComponent(pageId)}/messages`;
  } else {
    return { ok: false, error: `Canal Meta no soportado: ${channelKey}` };
  }

  let lastId = '';
  for (const chunk of chunks) {
    let payload;
    if (channelKey === 'whatsapp') {
      payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipientId,
        type: 'text',
        text: { preview_url: false, body: chunk }
      };
    } else if (channelKey === 'instagram') {
      payload = {
        recipient: { id: recipientId },
        message: { text: chunk }
      };
    } else {
      payload = {
        messaging_product: 'messenger',
        recipient: { id: recipientId },
        message: { text: chunk }
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(url, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });
      const raw = await response.text();
      let data = {};
      try { data = JSON.parse(raw); } catch {}
      if (!response.ok) {
        const msg = data?.error?.message || `HTTP ${response.status}: ${raw.slice(0, 200)}`;
        return { ok: false, error: msg };
      }
      lastId = data?.messages?.[0]?.id || data?.message_id || lastId;
    } catch (error) {
      return { ok: false, error: error.name === 'AbortError' ? 'Tiempo agotado al conectar con Meta.' : error.message };
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: true, externalMessageId: lastId };
}

async function metaGraphGet(pathWithQuery, accessToken) {
  const token = String(accessToken || '').trim();
  if (!token) return { ok: false, error: 'Falta el Access Token de Meta.' };
  const url = `https://graph.facebook.com/${DEFAULT_GRAPH_VERSION}/${pathWithQuery.replace(/^\/+/, '')}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { Authorization: `Bearer ${token}` }
    });
    const raw = await response.text();
    let data = {};
    try { data = JSON.parse(raw); } catch {}
    if (!response.ok) {
      const msg = data?.error?.message || `Error HTTP ${response.status}`;
      return { ok: false, error: msg, code: data?.error?.code };
    }
    return { ok: true, data };
  } catch (error) {
    return { ok: false, error: error.name === 'AbortError' ? 'Meta tardó demasiado en responder.' : error.message };
  } finally {
    clearTimeout(timer);
  }
}

async function verifyMetaChannelConnection(channelKey, channelConfig) {
  const token = String(channelConfig?.accessToken || '').trim();
  if (!token) return { ok: false, error: 'Pegá tu Access Token primero para verificar la conexión.' };

  if (channelKey === 'whatsapp') {
    const phoneId = String(channelConfig?.phoneNumberId || '').trim();
    if (!phoneId) return { ok: false, error: 'Falta el Phone Number ID de WhatsApp.' };
    const res = await metaGraphGet(`${encodeURIComponent(phoneId)}?fields=verified_name,display_phone_number,quality_rating`, token);
    if (!res.ok) return res;
    const d = res.data || {};
    return {
      ok: true,
      accountName: d.verified_name || d.display_phone_number || phoneId,
      detail: d.display_phone_number ? `Número: ${d.display_phone_number}` : `ID: ${phoneId}`
    };
  }

  if (channelKey === 'instagram') {
    const igId = String(channelConfig?.accountId || 'me').trim();
    const res = await metaGraphGet(`${encodeURIComponent(igId)}?fields=id,username,name`, token);
    if (!res.ok) return res;
    const d = res.data || {};
    return {
      ok: true,
      accountName: d.name || (d.username ? `@${d.username}` : d.id),
      detail: d.username ? `@${d.username}` : `ID: ${d.id || igId}`
    };
  }

  if (channelKey === 'messenger') {
    const pageId = String(channelConfig?.pageId || 'me').trim();
    const res = await metaGraphGet(`${encodeURIComponent(pageId)}?fields=id,name,category`, token);
    if (!res.ok) return res;
    const d = res.data || {};
    return {
      ok: true,
      accountName: d.name || d.id || pageId,
      detail: d.category ? `Categoría: ${d.category}` : `ID: ${d.id || pageId}`
    };
  }

  return { ok: false, error: 'Canal no reconocido.' };
}

function formatMetaProfileDocument(channelKey, payload) {
  const lines = [];
  const extractedBiz = {};

  if (channelKey === 'whatsapp') {
    const info = payload.info || {};
    const profile = payload.profile || {};
    const title = `WhatsApp Business · ${info.verified_name || info.display_phone_number || 'Perfil'}`;
    lines.push(`Perfil oficial de WhatsApp Business: ${info.verified_name || 'Negocio'}`);
    if (info.display_phone_number) { lines.push(`Teléfono WhatsApp: ${info.display_phone_number}`); extractedBiz.phone = info.display_phone_number; }
    if (profile.about) lines.push(`Estado / Acerca de: ${profile.about}`);
    if (profile.description) { lines.push(`Descripción del negocio: ${profile.description}`); extractedBiz.about = profile.description; }
    if (profile.address) { lines.push(`Dirección: ${profile.address}`); extractedBiz.address = profile.address; }
    if (profile.email) { lines.push(`Correo de contacto: ${profile.email}`); extractedBiz.email = profile.email; }
    if (profile.vertical) lines.push(`Rubro: ${profile.vertical}`);
    if (Array.isArray(profile.websites) && profile.websites.length) lines.push(`Sitios web: ${profile.websites.join(', ')}`);
    return { title, text: lines.join('\n\n'), extractedBiz };
  }

  if (channelKey === 'instagram') {
    const d = payload || {};
    const handle = d.username ? `@${d.username}` : (d.name || 'Instagram');
    const title = `Instagram · ${handle}`;
    lines.push(`Cuenta oficial de Instagram: ${d.name || handle} (${handle})`);
    if (d.biography) { lines.push(`Biografía de Instagram:\n${d.biography}`); extractedBiz.about = d.biography; }
    if (d.website) lines.push(`Sitio web en biografía: ${d.website}`);
    const media = Array.isArray(d.media?.data) ? d.media.data : [];
    const captions = media
      .map(m => ({ text: String(m?.caption || '').trim(), date: String(m?.timestamp || '').slice(0, 10) }))
      .filter(m => m.text.length >= 10);
    if (captions.length) {
      lines.push('Publicaciones recientes de Instagram:');
      for (const post of captions) {
        lines.push(`[${post.date || 'Publicación'}] ${post.text}`);
      }
    }
    return { title, text: lines.join('\n\n'), extractedBiz };
  }

  if (channelKey === 'messenger') {
    const d = payload || {};
    const title = `Facebook · ${d.name || 'Página'}`;
    lines.push(`Página oficial de Facebook: ${d.name || 'Negocio'}`);
    if (d.about) lines.push(`Resumen: ${d.about}`);
    if (d.description) { lines.push(`Descripción completa: ${d.description}`); extractedBiz.about = d.description || d.about; }
    if (d.single_line_address) { lines.push(`Dirección: ${d.single_line_address}`); extractedBiz.address = d.single_line_address; }
    if (d.phone) { lines.push(`Teléfono: ${d.phone}`); extractedBiz.phone = d.phone; }
    if (Array.isArray(d.emails) && d.emails[0]) { lines.push(`Correo: ${d.emails[0]}`); extractedBiz.email = d.emails[0]; }
    if (d.website) lines.push(`Sitio web: ${d.website}`);
    if (d.hours && typeof d.hours === 'object') {
      const hoursStr = Object.entries(d.hours).map(([k, v]) => `${k}: ${v}`).join(', ');
      if (hoursStr) { lines.push(`Horarios publicados: ${hoursStr}`); extractedBiz.hours = hoursStr; }
    }
    const posts = Array.isArray(d.posts?.data) ? d.posts.data : [];
    const messages = posts
      .map(p => ({ text: String(p?.message || '').trim(), date: String(p?.created_time || '').slice(0, 10) }))
      .filter(p => p.text.length >= 10);
    if (messages.length) {
      lines.push('Publicaciones recientes de Facebook:');
      for (const post of messages) {
        lines.push(`[${post.date || 'Publicación'}] ${post.text}`);
      }
    }
    return { title, text: lines.join('\n\n'), extractedBiz };
  }

  return { title: 'Red social', text: '', extractedBiz };
}

async function fetchMetaSocialKnowledge(channelKey, channelConfig) {
  const token = String(channelConfig?.accessToken || '').trim();
  if (!token) return { ok: false, error: 'Falta el Access Token para leer datos oficiales de Meta.' };

  if (channelKey === 'whatsapp') {
    const phoneId = String(channelConfig?.phoneNumberId || '').trim();
    if (!phoneId) return { ok: false, error: 'Falta el Phone Number ID de WhatsApp.' };
    const infoRes = await metaGraphGet(`${encodeURIComponent(phoneId)}?fields=verified_name,display_phone_number`, token);
    if (!infoRes.ok) return infoRes;
    const profRes = await metaGraphGet(`${encodeURIComponent(phoneId)}/whatsapp_business_profile?fields=about,address,description,email,vertical,websites`, token);
    const profile = profRes.ok ? (profRes.data?.data?.[0] || profRes.data || {}) : {};
    const formatted = formatMetaProfileDocument('whatsapp', { info: infoRes.data, profile });
    return { ok: true, ...formatted };
  }

  if (channelKey === 'instagram') {
    const igId = String(channelConfig?.accountId || 'me').trim();
    const res = await metaGraphGet(`${encodeURIComponent(igId)}?fields=id,username,name,biography,website,media.limit(12){caption,timestamp,permalink}`, token);
    if (!res.ok) return res;
    const formatted = formatMetaProfileDocument('instagram', res.data);
    return { ok: true, ...formatted };
  }

  if (channelKey === 'messenger') {
    const pageId = String(channelConfig?.pageId || 'me').trim();
    const res = await metaGraphGet(`${encodeURIComponent(pageId)}?fields=id,name,about,description,phone,emails,website,hours,single_line_address,posts.limit(12){message,created_time}`, token);
    if (!res.ok) return res;
    const formatted = formatMetaProfileDocument('messenger', res.data);
    return { ok: true, ...formatted };
  }

  return { ok: false, error: 'Canal no soportado.' };
}

module.exports = {
  safeEqual,
  verifyMetaSignature,
  parseMetaWebhookPayload,
  sendMetaMessage,
  verifyMetaChannelConnection,
  formatMetaProfileDocument,
  fetchMetaSocialKnowledge
};
