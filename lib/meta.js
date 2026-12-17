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

module.exports = {
  safeEqual,
  verifyMetaSignature,
  parseMetaWebhookPayload,
  sendMetaMessage
};
