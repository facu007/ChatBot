const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function createStorage({ rootDir }) {
  const supabaseUrl = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const supabaseKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const useSupabase = Boolean(supabaseUrl && supabaseKey);

  if (useSupabase) {
    return createSupabaseStorage(supabaseUrl, supabaseKey);
  }
  return createFileStorage(rootDir);
}

function createSupabaseStorage(baseUrl, serviceKey) {
  const headers = {
    apikey: serviceKey,
    'Content-Type': 'application/json',
    Prefer: 'return=representation'
  };
  if (serviceKey.startsWith('eyJ')) {
    headers.Authorization = `Bearer ${serviceKey}`;
  }

  async function request(endpoint, options = {}) {
    const response = await fetch(`${baseUrl}/rest/v1/${endpoint}`, {
      ...options,
      headers: { ...headers, ...(options.headers || {}) }
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Supabase error (${response.status}): ${text.slice(0, 300)}`);
    }
    if (response.status === 204) return null;
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  function mapUser(row) {
    if (!row) return null;
    return {
      id: row.id,
      businessId: row.business_id,
      name: row.name,
      email: row.email,
      salt: row.salt,
      passwordHash: row.password_hash,
      createdAt: row.created_at
    };
  }

  return {
    mode: 'supabase',
    async findUserByEmail(email) {
      const rows = await request(`nexo_users?email=eq.${encodeURIComponent(email)}&limit=1`);
      return mapUser(rows?.[0]);
    },
    async findUserById(id) {
      const rows = await request(`nexo_users?id=eq.${encodeURIComponent(id)}&limit=1`);
      return mapUser(rows?.[0]);
    },
    async createUserWithBusiness(user, workspace) {
      await request('nexo_businesses', {
        method: 'POST',
        body: JSON.stringify({
          id: user.businessId,
          public_id: workspace.publicId,
          data: workspace
        })
      });
      await request('nexo_users', {
        method: 'POST',
        body: JSON.stringify({
          id: user.id,
          business_id: user.businessId,
          name: user.name,
          email: user.email,
          salt: user.salt,
          password_hash: user.passwordHash,
          created_at: user.createdAt
        })
      });
    },
    async createSession(session) {
      await request('nexo_sessions', {
        method: 'POST',
        body: JSON.stringify({
          token_hash: session.tokenHash,
          user_id: session.userId,
          expires_at: new Date(session.expiresAt).toISOString()
        })
      });
    },
    async findSession(tokenHash) {
      const rows = await request(`nexo_sessions?token_hash=eq.${encodeURIComponent(tokenHash)}&limit=1`);
      const row = rows?.[0];
      if (!row) return null;
      const expiresAt = new Date(row.expires_at).getTime();
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        await this.deleteSession(tokenHash).catch(() => {});
        return null;
      }
      return { tokenHash: row.token_hash, userId: row.user_id, expiresAt };
    },
    async deleteSession(tokenHash) {
      await request(`nexo_sessions?token_hash=eq.${encodeURIComponent(tokenHash)}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=minimal' }
      });
    },
    async pruneExpiredSessions() {
      await request(`nexo_sessions?expires_at=lt.${encodeURIComponent(new Date().toISOString())}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=minimal' }
      }).catch(() => {});
    },
    async getBusinessById(businessId) {
      const rows = await request(`nexo_businesses?id=eq.${encodeURIComponent(businessId)}&limit=1`);
      return rows?.[0]?.data || null;
    },
    async getBusinessByPublicId(publicId) {
      const rows = await request(`nexo_businesses?public_id=eq.${encodeURIComponent(publicId)}&limit=1`);
      const row = rows?.[0];
      if (!row) return null;
      return { businessId: row.id, workspace: row.data };
    },
    async saveBusiness(businessId, workspace) {
      await request(`nexo_businesses?id=eq.${encodeURIComponent(businessId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          data: workspace,
          updated_at: new Date().toISOString()
        })
      });
    }
  };
}

function createFileStorage(rootDir) {
  const dataDir = process.env.VERCEL ? path.join('/tmp', 'nexo-data') : path.join(rootDir, '.data');
  const dbFile = path.join(dataDir, 'db.json');

  function emptyDb() {
    return { users: [], businesses: {}, sessions: [] };
  }

  function loadDb() {
    fs.mkdirSync(dataDir, { recursive: true });
    if (!fs.existsSync(dbFile)) return emptyDb();
    try {
      const value = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
      return { ...emptyDb(), ...value };
    } catch {
      throw new Error(`No se pudo leer ${dbFile}. Conservé el archivo para evitar sobrescribir datos.`);
    }
  }

  const db = loadDb();

  function persist() {
    fs.mkdirSync(dataDir, { recursive: true });
    const temporary = `${dbFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(db, null, 2), 'utf8');
    try {
      fs.renameSync(temporary, dbFile);
    } catch (error) {
      if (error && (error.code === 'EPERM' || error.code === 'EACCES')) {
        fs.copyFileSync(temporary, dbFile);
        try { fs.unlinkSync(temporary); } catch {}
      } else {
        try { fs.unlinkSync(temporary); } catch {}
        throw error;
      }
    }
  }

  return {
    mode: process.env.VERCEL ? 'vercel-tmp' : 'local',
    async findUserByEmail(email) {
      return db.users.find(u => u.email === email) || null;
    },
    async findUserById(id) {
      return db.users.find(u => u.id === id) || null;
    },
    async createUserWithBusiness(user, workspace) {
      db.users.push(user);
      db.businesses[user.businessId] = workspace;
      persist();
    },
    async createSession(session) {
      db.sessions.push(session);
      persist();
    },
    async findSession(tokenHash) {
      return db.sessions.find(s => s.tokenHash === tokenHash && s.expiresAt > Date.now()) || null;
    },
    async deleteSession(tokenHash) {
      const before = db.sessions.length;
      db.sessions = db.sessions.filter(s => s.tokenHash !== tokenHash);
      if (db.sessions.length !== before) persist();
    },
    async pruneExpiredSessions() {
      const now = Date.now();
      const before = db.sessions.length;
      db.sessions = db.sessions.filter(s => s.expiresAt > now);
      if (db.sessions.length !== before) persist();
    },
    async getBusinessById(businessId) {
      return db.businesses[businessId] || null;
    },
    async getBusinessByPublicId(publicId) {
      for (const [businessId, workspace] of Object.entries(db.businesses)) {
        if (workspace?.publicId === publicId) return { businessId, workspace };
      }
      return null;
    },
    async saveBusiness(businessId, workspace) {
      db.businesses[businessId] = workspace;
      persist();
    }
  };
}

module.exports = { createStorage };
