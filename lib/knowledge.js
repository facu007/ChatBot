const dns = require('node:dns').promises;
const net = require('node:net');

const STOP_WORDS = new Set([
  'que','como','cual','cuales','cuanto','cuantos','donde','cuando','tienen','tiene',
  'para','por','con','una','uno','los','las','del','desde','esta','este','estas','estos',
  'hola','quiero','puedo','pueden','me','mi','el','la','un','y','es','hay','se','en',
  'de','a','al','o','su','sus','mas','favor','buenas','buenos','dia','dias','tardes',
  'noches','sobre','pero','todo','toda','muy','son','fue','ser','nos','te','tu','tus'
]);

function cleanString(value, max = 5000) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function normalize(text) {
  return cleanString(text, 8000)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9+\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function keywords(text) {
  return normalize(text).filter(w => !STOP_WORDS.has(w) && w.length > 2);
}

function wantsHuman(message) {
  const q = normalize(message).join(' ');
  return /\b(humano|persona|emplead|asesor|agente|operador|representante|hablar con alguien|atencion humana|quiero hablar con|pasame con|derivame)\b/.test(q);
}

function detectTopicAndSentiment(message) {
  const q = normalize(message).join(' ');
  let topic = 'Consulta general';
  if (wantsHuman(message)) topic = 'Derivación a humano';
  else if (/\b(precio|precios|cuesta|sale|valor|tarifa|presupuesto|cotiz)\b/.test(q)) topic = 'Precios';
  else if (/\b(turno|turnos|reserv|agenda|disponib|cita)\b/.test(q)) topic = 'Turnos / Reservas';
  else if (/\b(horario|horarios|abren|cierran|abierto|abierta)\b/.test(q)) topic = 'Horarios';
  else if (/\b(ubicacion|direccion|queda|local|llegar|sucursal)\b/.test(q)) topic = 'Ubicación';
  else if (/\b(pago|pagar|tarjeta|efectivo|cuotas|debito|credito|mercadopago|transferencia)\b/.test(q)) topic = 'Pagos';
  else if (/\b(problema|error|reclamo|queja|no funciona|cancelar|devolucion|urgente)\b/.test(q)) topic = 'Soporte';
  else if (/\b(servicio|servicios|hacen|ofrecen|catalogo|producto|productos)\b/.test(q)) topic = 'Servicios';

  let sentiment = 'Neutral';
  if (/\b(urgente|enojad|horrible|pesim|estafa|reclamo|queja|nadie responde|malisimo|problema grave)\b/.test(q)) {
    sentiment = 'Urgente';
  } else if (/\b(gracias|genial|excelente|perfecto|buenisimo|encanto|muy bien|joya)\b/.test(q)) {
    sentiment = 'Positivo';
  }
  return { topic, sentiment };
}

function chunkText(text, maxChars = 750, overlap = 100) {
  const cleaned = String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!cleaned) return [];

  const paragraphs = cleaned.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
  const chunks = [];
  let current = '';

  for (const para of paragraphs) {
    if (para.length > maxChars) {
      if (current) {
        chunks.push(current.trim());
        current = '';
      }
      let start = 0;
      while (start < para.length && chunks.length < 50) {
        const slice = para.slice(start, start + maxChars).trim();
        if (slice) chunks.push(slice);
        if (start + maxChars >= para.length) break;
        start += Math.max(100, maxChars - overlap);
      }
      continue;
    }
    if ((current + '\n\n' + para).trim().length <= maxChars) {
      current = current ? `${current}\n\n${para}` : para;
    } else {
      if (current) chunks.push(current.trim());
      current = para;
    }
    if (chunks.length >= 50) break;
  }
  if (current && chunks.length < 50) chunks.push(current.trim());
  return chunks;
}

function isPrivateIp(ip) {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80') || lower.startsWith('::ffff:')) {
      return true;
    }
    return false;
  }
  return true;
}

async function assertSafePublicUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('La URL no es válida. Usá una dirección completa con https://.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Solo se permiten direcciones http:// o https://.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('No se permite importar direcciones locales o privadas.');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('No se permite importar direcciones IP privadas.');
    return parsed;
  }
  const records = await dns.lookup(host, { all: true }).catch(() => []);
  if (!records.length) throw new Error('No se pudo resolver el dominio de esa URL.');
  for (const rec of records) {
    if (isPrivateIp(rec.address)) {
      throw new Error('El dominio apunta a una dirección privada y fue bloqueado por seguridad.');
    }
  }
  return parsed;
}

function decodeHtmlEntities(text) {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function extractMetaAndJsonLd(html) {
  const parts = [];
  const metaRegex = /<meta[^>]+(?:property|name)=["'](og:title|og:description|description|twitter:description)["'][^>]+content=["']([^"']+)["'][^>]*>/gi;
  let m;
  const seen = new Set();
  while ((m = metaRegex.exec(html)) !== null) {
    const val = decodeHtmlEntities(m[2]).replace(/\s+/g, ' ').trim();
    if (val && !seen.has(val)) { seen.add(val); parts.push(val); }
  }
  const metaRegexRev = /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](og:title|og:description|description|twitter:description)["'][^>]*>/gi;
  while ((m = metaRegexRev.exec(html)) !== null) {
    const val = decodeHtmlEntities(m[1]).replace(/\s+/g, ' ').trim();
    if (val && !seen.has(val)) { seen.add(val); parts.push(val); }
  }
  const ldRegex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  while ((m = ldRegex.exec(html)) !== null) {
    try {
      const obj = JSON.parse(m[1].trim());
      const items = Array.isArray(obj) ? obj : [obj];
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const fields = [item.name, item.description, item.telephone, item.email, item.openingHours, item.priceRange]
          .flat()
          .filter(v => typeof v === 'string' && v.trim());
        if (item.address && typeof item.address === 'object') {
          const addr = [item.address.streetAddress, item.address.addressLocality, item.address.addressRegion].filter(Boolean).join(', ');
          if (addr) fields.push(`Dirección: ${addr}`);
        }
        if (fields.length) parts.push(fields.join(' · '));
      }
    } catch {}
  }
  return parts.join('\n\n').trim();
}

function htmlToReadableText(html) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : '';
  const metaText = extractMetaAndJsonLd(html);

  const stripped = html
    .replace(/<(script|style|noscript|svg|iframe|canvas|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|section|article|li|h1|h2|h3|h4|h5|h6|tr|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const bodyText = decodeHtmlEntities(stripped)
    .replace(/[ \t]+/g, ' ')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const text = [metaText, bodyText].filter(Boolean).join('\n\n').trim();
  return { title, text, metaText };
}

function looksLikeGenericLoginText(text) {
  const s = String(text || '').toLowerCase();
  return /welcome back to instagram|sign in to check out|login\s*[•·\-|]\s*instagram|iniciar sesi[oó]n\s*[•·\-|]\s*instagram|log into facebook|iniciar sesi[oó]n en facebook|you must log in to continue|sign up for instagram/.test(s);
}

function looksLikeSocialLoginWall(rawUrl, title, text) {
  const host = (() => { try { return new URL(rawUrl).hostname.toLowerCase(); } catch { return ''; } })();
  const isMetaHost = host.includes('instagram.com') || host.includes('facebook.com') || host.includes('fb.com');
  if (!isMetaHost) return false;
  if (looksLikeGenericLoginText(`${title}\n${text.slice(0, 1200)}`)) return true;
  const sample = `${title} ${text.slice(0, 600)}`.toLowerCase();
  const hasLoginSignals = /iniciar sesi[oó]n|log in|create an account|reg[ií]strate/.test(sample);
  return hasLoginSignals && text.length < 1500;
}

function extractInternalLinks(html, baseUrl) {
  const base = new URL(baseUrl);
  const hrefRegex = /<a[^>]+href=["']([^"'#]+)["'][^>]*>/gi;
  const seen = new Set([base.pathname.replace(/\/+$/, '') || '/']);
  const scored = [];
  const priorityRe = /(servicio|service|precio|pricing|tarifa|producto|catalogo|tienda|shop|contacto|contact|nosotro|about|faq|pregunta|horario|turno|reserva|sucursal|ubicacion)/i;
  const skipRe = /\.(jpg|jpeg|png|gif|webp|svg|ico|pdf|zip|css|js|mp4|woff2?)$/i;

  let m;
  while ((m = hrefRegex.exec(html)) !== null) {
    const rawHref = m[1].trim();
    if (!rawHref || /^(mailto:|tel:|javascript:|data:)/i.test(rawHref)) continue;
    try {
      const u = new URL(rawHref, base);
      if (u.origin !== base.origin) continue;
      if (skipRe.test(u.pathname)) continue;
      const normPath = u.pathname.replace(/\/+$/, '') || '/';
      if (seen.has(normPath) || normPath.length > 120) continue;
      seen.add(normPath);
      const score = priorityRe.test(normPath) ? 10 : (normPath.split('/').length <= 2 ? 3 : 1);
      scored.push({ url: `${u.origin}${u.pathname}`, score });
    } catch {}
    if (scored.length >= 40) break;
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, 8).map(x => x.url);
}

async function fetchUrlKnowledge(rawUrl) {
  let currentUrl = (await assertSafePublicUrl(rawUrl)).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    let response = null;
    for (let hop = 0; hop < 5; hop++) {
      response = await fetch(currentUrl, {
        method: 'GET',
        signal: controller.signal,
        redirect: 'manual',
        headers: {
          'User-Agent': 'NexoKnowledgeBot/1.0 (+https://nexo.local)',
          Accept: 'text/html, text/plain, text/markdown;q=0.9, */*;q=0.1'
        }
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        if (!location) throw new Error('Redirección inválida sin cabecera Location.');
        const nextUrl = new URL(location, currentUrl).toString();
        currentUrl = (await assertSafePublicUrl(nextUrl)).toString();
        continue;
      }
      break;
    }
    if (!response) throw new Error('No se recibió respuesta del sitio.');
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      throw new Error('La URL tiene demasiadas redirecciones.');
    }
    if (!response.ok) {
      throw new Error(`El sitio respondió con estado HTTP ${response.status}.`);
    }
    const parsed = new URL(currentUrl);
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    const raw = (await response.text()).slice(0, 1500000);
    const isHtml = contentType.includes('text/html') || /<html[\s>]/i.test(raw.slice(0, 500));
    const parsedHtml = isHtml ? htmlToReadableText(raw) : { title: parsed.hostname, text: raw.trim(), metaText: '' };
    const { title, text, metaText } = parsedHtml;
    const isLoginWall = looksLikeSocialLoginWall(parsed.toString(), title, text);
    const metaUsable = metaText.length >= 60 && !looksLikeGenericLoginText(metaText);
    if (isLoginWall && !metaUsable) {
      throw new Error('Instagram/Facebook bloqueó la lectura pública con pantalla de inicio de sesión. Conectá tu Access Token en el Paso 2, pegá el link de tu sitio web/Linktree, o pegá tu biografía acá abajo.');
    }
    const finalText = isLoginWall && metaUsable ? metaText : text;
    const chunks = chunkText(finalText);
    if (!chunks.length) {
      throw new Error('No se encontró texto legible en esa página (puede requerir JavaScript o inicio de sesión).');
    }
    const internalLinks = isHtml && !isLoginWall ? extractInternalLinks(raw, parsed.toString()) : [];
    const discoveredLinks = [];
    const linkMatches = finalText.match(/https?:\/\/[^\s"'<>()]+/gi) || [];
    for (const candidate of linkMatches) {
      const cleanedLink = candidate.replace(/[.,;!?)]+$/, '');
      try {
        const u = new URL(cleanedLink);
        const h = u.hostname.toLowerCase();
        if (h !== parsed.hostname.toLowerCase() && !h.includes('instagram.com') && !h.includes('facebook.com') && !h.includes('fbcdn.net') && !h.includes('cdninstagram.com')) {
          if (!discoveredLinks.includes(u.toString())) discoveredLinks.push(u.toString());
        }
      } catch {}
      if (discoveredLinks.length >= 2) break;
    }
    return {
      title: cleanString(title || parsed.hostname, 160),
      url: parsed.toString(),
      chunks,
      rawText: finalText,
      internalLinks,
      discoveredLinks,
      charCount: finalText.length
    };
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error('La página tardó demasiado en responder (tiempo agotado).');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWebsiteKnowledge(rawUrl, { maxSubpages = 4 } = {}) {
  const rootPage = await fetchUrlKnowledge(rawUrl);
  const host = new URL(rootPage.url).hostname.toLowerCase();
  const isMetaHost = host.includes('instagram.com') || host.includes('facebook.com') || host.includes('fb.com');
  const subUrls = isMetaHost ? [] : (rootPage.internalLinks || []).slice(0, maxSubpages);

  const pages = [{ title: rootPage.title, url: rootPage.url, rawText: rootPage.rawText }];
  if (subUrls.length) {
    const settled = await Promise.allSettled(subUrls.map(u => fetchUrlKnowledge(u)));
    for (const item of settled) {
      if (item.status === 'fulfilled' && item.value?.rawText) {
        pages.push({ title: item.value.title, url: item.value.url, rawText: item.value.rawText.slice(0, 6000) });
      }
    }
  }

  const combinedText = pages.map(p => `[Página: ${p.title} (${p.url})]\n${p.rawText}`).join('\n\n');
  const chunks = chunkText(combinedText);
  return {
    title: rootPage.title,
    url: rootPage.url,
    chunks: chunks.length ? chunks : rootPage.chunks,
    rawText: combinedText,
    pagesCrawled: pages.length,
    discoveredLinks: rootPage.discoveredLinks || [],
    charCount: combinedText.length
  };
}

function retrieveRelevantChunks(query, workspace, limit = 5) {
  const sources = Array.isArray(workspace?.knowledgeSources) ? workspace.knowledgeSources : [];
  if (!sources.length) return [];

  const qWords = keywords(query);
  const qNorm = normalize(query).join(' ');
  const scored = [];

  for (const src of sources) {
    const chunks = Array.isArray(src.chunks) ? src.chunks : [];
    for (let idx = 0; idx < chunks.length; idx++) {
      const text = chunks[idx];
      const cWords = new Set(keywords(`${src.title || ''} ${text}`));
      let score = 0;
      for (const w of qWords) {
        if (cWords.has(w)) score += 2;
        else {
          for (const cw of cWords) {
            if (cw.length >= 4 && w.length >= 4 && (cw.startsWith(w) || w.startsWith(cw))) {
              score += 1;
              break;
            }
          }
        }
      }
      if (qNorm.length >= 6 && normalize(text).join(' ').includes(qNorm)) {
        score += 4;
      }
      if (score > 0) {
        scored.push({ sourceTitle: src.title, sourceType: src.type, url: src.url || '', text, score });
      }
    }
  }

  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

function normalizeSocialInput(rawInput, channelKey = '') {
  const input = cleanString(rawInput, 400);
  if (!input) return { url: '', detectedChannel: channelKey || 'web', extractedPhone: '' };

  // Handle @username directly
  if (/^@[a-zA-Z0-9._-]{2,60}$/.test(input)) {
    const handle = input.slice(1);
    const ch = channelKey === 'messenger' ? 'messenger' : 'instagram';
    const url = ch === 'messenger' ? `https://www.facebook.com/${handle}` : `https://www.instagram.com/${handle}/`;
    return { url, detectedChannel: ch, extractedPhone: '' };
  }

  // Handle raw phone number in WhatsApp field
  if (channelKey === 'whatsapp' && /^\+?[0-9\s\-()]{8,22}$/.test(input)) {
    const digits = input.replace(/\D/g, '');
    return { url: `https://wa.me/${digits}`, detectedChannel: 'whatsapp', extractedPhone: `+${digits}` };
  }

  const withScheme = /^https?:\/\//i.test(input) ? input : `https://${input}`;
  let parsed;
  try { parsed = new URL(withScheme); }
  catch { return { url: '', detectedChannel: channelKey || 'web', extractedPhone: '' }; }

  const host = parsed.hostname.toLowerCase();
  let detectedChannel = channelKey || 'web';
  let extractedPhone = '';

  if (host.includes('instagram.com')) detectedChannel = 'instagram';
  else if (host.includes('facebook.com') || host.includes('fb.com') || host.includes('m.me')) detectedChannel = 'messenger';
  else if (host.includes('wa.me') || host.includes('whatsapp.com')) {
    detectedChannel = 'whatsapp';
    const pathDigits = parsed.pathname.replace(/\D/g, '');
    const queryDigits = String(parsed.searchParams.get('phone') || '').replace(/\D/g, '');
    const digits = pathDigits.length >= 8 ? pathDigits : queryDigits;
    if (digits.length >= 8) extractedPhone = `+${digits}`;
  }

  return { url: parsed.toString(), detectedChannel, extractedPhone };
}

function extractStructuredFallback(text, hints = {}) {
  const raw = String(text || '');
  const business = {};

  if (hints.phone) business.phone = hints.phone;
  const emailMatch = raw.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  if (emailMatch) business.email = emailMatch[0].toLowerCase();

  if (!business.phone) {
    const phoneMatch = raw.match(/(?:\+?\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?)?\d{3,4}[\s.-]\d{4}/);
    if (phoneMatch && phoneMatch[0].replace(/\D/g, '').length >= 8) {
      business.phone = phoneMatch[0].trim();
    }
  }

  const hoursMatch = raw.match(/(?:horarios?(?:\s+de\s+atenci[oó]n)?|abiertos?|atenci[oó]n)\s*[:\-]\s*([^\n.]{6,120})/i)
    || raw.match(/\b((?:lun(?:es)?|mar(?:tes)?|mi[eé]r(?:coles)?|jue(?:ves)?|vie(?:rnes)?|s[aá]b(?:ado)?s?|dom(?:ingo)?s?)\s+(?:a|y|-)\s+(?:lun(?:es)?|mar(?:tes)?|mi[eé]r(?:coles)?|jue(?:ves)?|vie(?:rnes)?|s[aá]b(?:ado)?s?|dom(?:ingo)?s?)[^\n.]{0,60})/i);
  if (hoursMatch) business.hours = cleanString(hoursMatch[1], 180);

  const addrMatch = raw.match(/(?:direcci[oó]n|ubicaci[oó]n)\s*[:\-]\s*([^\n]{6,140})/i)
    || raw.match(/(?:estamos en|local en)\s+([^\n.]{6,120})/i)
    || raw.match(/\b((?:Av\.|Avenida|Calle|Bv\.|Boulevard|Diag\.|Diagonal)\s+[A-ZÁÉÍÓÚÑ][^\n,|]{4,90})/i);
  if (addrMatch) business.address = cleanString(addrMatch[1], 220);

  const payTokens = [];
  if (/mercado\s*pago/i.test(raw)) payTokens.push('Mercado Pago');
  if (/transferencia/i.test(raw)) payTokens.push('Transferencia');
  if (/efectivo/i.test(raw)) payTokens.push('Efectivo');
  if (/d[eé]bito/i.test(raw)) payTokens.push('Débito');
  if (/cr[eé]dito|cuotas/i.test(raw)) payTokens.push('Tarjeta de crédito');
  if (payTokens.length) business.payments = payTokens.join(', ');

  const firstLines = raw.split(/\n+/).map(l => l.trim()).filter(l => l.length >= 25 && l.length <= 450);
  if (firstLines[0]) business.about = cleanString(firstLines[0], 450);

  const services = [];
  for (const line of raw.split(/\n+/)) {
    const m = line.match(/^\s*[-•*]\s*([^:$\n]{3,80})[:\-]\s*\$?\s*([0-9][0-9.,]{2,12})(?:.*?\((\d{1,4})\s*min\))?/i);
    if (!m) continue;
    const price = Number(m[2].replace(/\./g, '').replace(',', '.'));
    if (!Number.isFinite(price)) continue;
    services.push({
      name: cleanString(m[1], 120),
      description: 'Servicio detectado desde tu red social.',
      price: Math.max(0, Math.round(price)),
      duration: m[3] ? Number(m[3]) : 0
    });
    if (services.length >= 8) break;
  }

  return { business, services, faqs: [] };
}

module.exports = {
  cleanString,
  normalize,
  keywords,
  wantsHuman,
  detectTopicAndSentiment,
  chunkText,
  assertSafePublicUrl,
  fetchUrlKnowledge,
  fetchWebsiteKnowledge,
  looksLikeSocialLoginWall,
  normalizeSocialInput,
  extractStructuredFallback,
  retrieveRelevantChunks
};
