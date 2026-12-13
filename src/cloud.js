'use strict';
// Grupo en la nube: Supabase (REST + inicio de sesión anónimo), sin librerías.
const fs = require('fs');
const path = require('path');

function loadConfig(dir) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dir, 'cloud-config.json'), 'utf8'));
    if (c && /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(c.url || '') && c.anon) return { url: c.url.replace(/\/$/, ''), anon: c.anon };
  } catch {}
  return null;
}

function createCloud({ config, sessionFile, fetchImpl = fetch }) {
  let session = null;
  try { session = JSON.parse(fs.readFileSync(sessionFile, 'utf8')); } catch {}
  const persist = () => {
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    fs.writeFileSync(sessionFile + '.tmp', JSON.stringify(session));
    fs.renameSync(sessionFile + '.tmp', sessionFile);
  };

  async function authCall(pathAndQuery, body) {
    const r = await fetchImpl(config.url + '/auth/v1/' + pathAndQuery, {
      method: 'POST',
      headers: { apikey: config.anon, 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error(j.msg || j.error_description || j.message || ('Error de acceso ' + r.status));
    session = { access: j.access_token, refresh: j.refresh_token, user: j.user && j.user.id, exp: Date.now() + (j.expires_in || 3600) * 1000 };
    persist();
  }

  async function ensure() {
    if (!session) await authCall('signup', {});
    else if (Date.now() > session.exp - 60000) {
      try { await authCall('token?grant_type=refresh_token', { refresh_token: session.refresh }); }
      catch { session = null; await authCall('signup', {}); }
    }
  }

  async function rest(method, p, body, prefer, retried) {
    await ensure();
    const headers = { apikey: config.anon, Authorization: 'Bearer ' + session.access, 'Content-Type': 'application/json' };
    if (prefer) headers.Prefer = prefer;
    const r = await fetchImpl(config.url + '/rest/v1/' + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status === 401 && !retried) { session.exp = 0; return rest(method, p, body, prefer, true); }
    const txt = await r.text();
    let j = null; try { j = txt ? JSON.parse(txt) : null; } catch {}
    if (!r.ok) throw new Error((j && (j.message || j.hint)) || ('Error ' + r.status));
    return j;
  }

  const q = encodeURIComponent;
  const ops = {
    status: async () => { await ensure(); return { ok: true, user: session.user }; },
    groups: () => rest('GET', 'grupos?select=id,codigo,nombre,creado&order=creado'),
    create: ({ nombre, yo }) => rest('POST', 'rpc/crear_grupo', { p_nombre: String(nombre || 'Grupo'), p_mi_nombre: String(yo || 'Yo') }),
    join: ({ codigo, yo }) => rest('POST', 'rpc/unirse', { p_codigo: String(codigo || ''), p_mi_nombre: String(yo || 'Yo') }),
    members: ({ grupo }) => rest('GET', `miembros?select=user_id,nombre,unido&grupo_id=eq.${q(grupo)}&order=unido`),
    items: ({ grupo }) => rest('GET', `compartido?select=id,user_id,tipo,datos,actualizado&grupo_id=eq.${q(grupo)}&order=actualizado.desc`),
    put: ({ grupo, tipo, id, datos }) => rest('POST', 'compartido', { grupo_id: grupo, tipo, id: String(id), datos, actualizado: new Date().toISOString() }, 'resolution=merge-duplicates,return=minimal'),
    del: ({ grupo, tipo, id }) => rest('DELETE', `compartido?grupo_id=eq.${q(grupo)}&tipo=eq.${q(tipo)}&id=eq.${q(id)}&user_id=eq.${q(session && session.user)}`),
    leave: ({ grupo }) => rest('DELETE', `miembros?grupo_id=eq.${q(grupo)}&user_id=eq.${q(session && session.user)}`),
    rename: ({ grupo, yo }) => rest('PATCH', `miembros?grupo_id=eq.${q(grupo)}&user_id=eq.${q(session && session.user)}`, { nombre: String(yo || '').slice(0, 40) }),
  };

  return {
    async call(op, args) {
      if (!ops[op]) throw new Error('Operación desconocida');
      return ops[op](args || {});
    },
    me: () => session && session.user,
  };
}

module.exports = { loadConfig, createCloud };
