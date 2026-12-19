const crypto = require('node:crypto');

const PREFIX = 'enc:v1:';
let warnedMissingKey = false;

function getKeyBuffer() {
  const raw = String(process.env.ENCRYPTION_KEY || '').trim();
  if (!raw) return null;
  if (/^[a-f0-9]{64}$/i.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

function encryptSecret(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text.startsWith(PREFIX)) return text;
  const key = getKeyBuffer();
  if (!key) {
    if (process.env.VERCEL && !warnedMissingKey) {
      warnedMissingKey = true;
      console.warn('SECURITY WARNING: ENCRYPTION_KEY no está configurada; los tokens se guardan sin cifrar.');
    }
    return text;
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decryptSecret(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (!text.startsWith(PREFIX)) return text;
  const key = getKeyBuffer();
  if (!key) {
    console.error('No se puede descifrar un secreto porque falta ENCRYPTION_KEY.');
    return '';
  }
  const parts = text.slice(PREFIX.length).split(':');
  if (parts.length !== 3) return '';
  try {
    const iv = Buffer.from(parts[0], 'base64');
    const tag = Buffer.from(parts[1], 'base64');
    const ciphertext = Buffer.from(parts[2], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    console.error('Falló el descifrado de un secreto (revisá ENCRYPTION_KEY).');
    return '';
  }
}

function maskSecret(value) {
  const plain = decryptSecret(value);
  if (!plain) return '';
  if (plain.length <= 8) return '••••••••';
  return `${plain.slice(0, 4)}••••${plain.slice(-4)}`;
}

module.exports = {
  encryptSecret,
  decryptSecret,
  maskSecret
};
