'use strict';
// Grupo en la nube: Supabase (REST + inicio de sesión anónimo), sin librerías.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');

const USER_DOMAIN = 'usuarios.burned.app';
function toEmail(u) {
  u = String(u || '').trim().toLowerCase();
  if (u.includes('@')) return u;
  if (!/^[a-z0-9_.-]{3,30}$/.test(u)) throw new Error('El usuario debe tener de 3 a 30 letras, números, punto, guion o guion bajo');
  return u + '@' + USER_DOMAIN;
}
const fromEmail = (e) => String(e || '').endsWith('@' + USER_DOMAIN) ? e.slice(0, -USER_DOMAIN.length - 1) : (e || '');
const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function loadConfig(dir) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dir, 'cloud-config.json'), 'utf8'));
    if (c && /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(c.url || '') && c.anon) return { url: c.url.replace(/\/$/, ''), anon: c.anon };
  } catch {}
  return null;
}

function createCloud({ config, sessionFile, fetchImpl = fetch, openExternal = null, callbackPort = 53682 }) {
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
    setSession(j);
  }
  function setSession(j) {
    const u = j.user || {};
    session = { access: j.access_token, refresh: j.refresh_token, user: u.id, anon: !!u.is_anonymous, email: u.email || '', exp: Date.now() + (j.expires_in || 3600) * 1000 };
    persist();
  }
  async function authJson(method, pathAndQuery, body, bearer) {
    const headers = { apikey: config.anon, 'Content-Type': 'application/json' };
    if (bearer) headers.Authorization = 'Bearer ' + bearer;
    const r = await fetchImpl(config.url + '/auth/v1/' + pathAndQuery, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(authMsg(j, r.status));
    return j;
  }
  function authMsg(j, status) {
    const m = j.msg || j.error_description || j.message || j.error || ('Error ' + status);
    if (/invalid login credentials/i.test(m)) return 'Usuario o contraseña incorrectos';
    if (/already registered|already been registered|already exists/i.test(m)) return 'Ese usuario ya existe';
    if (/password should be at least/i.test(m)) return 'La contraseña es demasiado corta (mínimo 6)';
    if (/email not confirmed/i.test(m)) return 'Falta confirmar el correo (desactiva Confirm email en Supabase)';
    if (/provider is not enabled|unsupported provider/i.test(m)) return 'El inicio con Google no está activado en Supabase';
    return m;
  }
  function googleFlow() {
    if (!openExternal) throw new Error('No disponible');
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const redirect = `http://127.0.0.1:${callbackPort}/callback`;
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (err, code) => { if (done) return; done = true; clearTimeout(t); server.close(); err ? reject(err) : resolve(code); };
      const server = http.createServer((req, res) => {
        const u = new URL(req.url, redirect);
        if (u.pathname !== '/callback') { res.writeHead(404); res.end(); return; }
        const code = u.searchParams.get('code');
        const err = u.searchParams.get('error_description') || u.searchParams.get('error');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><meta charset="utf-8"><title>Burned</title><body style="font-family:system-ui;background:#3a0f0c;color:#fff;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h1>${code ? 'Listo' : 'No se pudo iniciar sesión'}</h1><p>${code ? 'Ya puedes cerrar esta pestaña y volver a Burned.' : String(err || '').replace(/[<>&]/g, '')}</p></div>`);
        code ? finish(null, code) : finish(new Error(err || 'Inicio cancelado'));
      });
      const t = setTimeout(() => finish(new Error('Se agotó el tiempo para entrar con Google')), 5 * 60 * 1000);
      server.on('error', (e) => finish(new Error('No se pudo abrir el puerto de inicio de sesión: ' + e.message)));
      server.listen(callbackPort, '127.0.0.1', () => {
        openExternal(`${config.url}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirect)}&code_challenge=${challenge}&code_challenge_method=s256`);
      });
    }).then(async (code) => {
      const j = await authJson('POST', 'token?grant_type=pkce', { auth_code: code, code_verifier: verifier });
      setSession(j);
    });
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
  const account = () => session ? { user: session.user, anon: session.anon, name: fromEmail(session.email), email: session.email } : null;
  const ops = {
    account: async () => account(),
    signup: async ({ usuario, clave }) => {
      const email = toEmail(usuario);
      if (session && session.anon) {
        await ensure();
        const j = await authJson('PUT', 'user', { email, password: String(clave || '') }, session.access);
        if (j.email !== email && !(j.new_email === email)) throw new Error('No se pudo crear la cuenta');
        await authCall('token?grant_type=refresh_token', { refresh_token: session.refresh });
        if (session.anon) { session.anon = false; session.email = email; persist(); }
      } else {
        const j = await authJson('POST', 'signup', { email, password: String(clave || '') });
        if (!j.access_token) throw new Error('Falta confirmar el correo (desactiva Confirm email en Supabase)');
        setSession(j);
      }
      return account();
    },
    login: async ({ usuario, clave }) => { setSession(await authJson('POST', 'token?grant_type=password', { email: toEmail(usuario), password: String(clave || '') })); return account(); },
    google: async () => { await googleFlow(); return account(); },
    logout: async () => { try { if (session) await authJson('POST', 'logout', {}, session.access); } catch {} session = null; try { fs.unlinkSync(sessionFile); } catch {} return null; },
    pull: () => rest('GET', 'datos_usuario?select=tipo,contenido,actualizado'),
    push: ({ tipo, contenido }) => rest('POST', 'datos_usuario', { tipo, contenido, actualizado: new Date().toISOString() }, 'resolution=merge-duplicates,return=minimal'),
    purge: async () => { await ensure(); const me = q(session.user); await rest('DELETE', `compartido?user_id=eq.${me}`); return rest('DELETE', `miembros?user_id=eq.${me}`); },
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

module.exports = { loadConfig, createCloud, toEmail, fromEmail };
