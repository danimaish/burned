'use strict';
// Grupo en la nube: Supabase (REST + inicio de sesión anónimo), sin librerías.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');

const USER_RE = /^[a-z0-9_.-]{3,30}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
function checkSignup({ usuario, email, clave }) {
  const u = String(usuario || '').trim().toLowerCase();
  if (!USER_RE.test(u)) throw new Error('El usuario debe tener de 3 a 30 caracteres: letras, números, punto, guion o guion bajo');
  if (!EMAIL_RE.test(String(email || '').trim())) throw new Error('Ese email no parece válido');
  const c = String(clave || '');
  if (c.length < 8 || !/[a-zA-Z]/.test(c) || !/\d/.test(c)) throw new Error('La contraseña necesita al menos 8 caracteres, con letras y números');
  return { usuario: u, email: String(email).trim().toLowerCase(), clave: c };
}
const b64url = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function loadConfig(dir) {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dir, 'cloud-config.json'), 'utf8'));
    if (c && /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(c.url || '') && c.anon) return { url: c.url.replace(/\/$/, ''), anon: c.anon };
  } catch {}
  return null;
}

function createCloud({ config, sessionFile, fetchImpl = fetch, openExternal = null, callbackPort = 53682, onAuth = null }) {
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
    const m = u.user_metadata || {};
    session = { access: j.access_token, refresh: j.refresh_token, user: u.id, anon: !!u.is_anonymous, email: u.email || '', name: m.username || m.full_name || m.name || (u.email ? u.email.split('@')[0] : ''), exp: Date.now() + (j.expires_in || 3600) * 1000 };
    if (onAuth && !session.anon) onAuth(account());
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
    if (/database error saving new user/i.test(m)) return 'Ese nombre de usuario ya está cogido';
    if (/token has expired or is invalid|otp.*(expired|invalid)/i.test(m)) return 'El código no es correcto o ha caducado';
    if (/for security purposes|rate limit/i.test(m)) return 'Espera un poco antes de volver a intentarlo';
    if (/already registered|already been registered|already exists/i.test(m)) return 'Ya hay una cuenta con ese email';
    if (/password should be at least/i.test(m)) return 'La contraseña es demasiado corta (mínimo 6)';
    if (/email not confirmed/i.test(m)) return 'Todavía no has confirmado tu correo';
    if (/provider is not enabled|unsupported provider/i.test(m)) return 'El inicio con Google no está activado en Supabase';
    return m;
  }
  // Servidor local para recibir el ?code= de Google y del enlace de confirmación
  const waiting = new Map();
  let server = null;
  const page = (ok, msg) => `<!doctype html><meta charset="utf-8"><title>Burned</title><body style="font-family:system-ui;background:#3a0f0c;color:#fff;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h1>${ok ? 'Listo' : 'No se pudo completar'}</h1><p>${String(msg).replace(/[<>&]/g, '')}</p></div>`;
  function waitFor(route, minutes) {
    return new Promise((resolve, reject) => {
      const prev = waiting.get(route); if (prev) prev.reject(new Error('Sustituido'));
      const t = setTimeout(() => { waiting.delete(route); stopIfIdle(); reject(new Error('Se agotó el tiempo')); }, minutes * 60000);
      waiting.set(route, { resolve: (c) => { clearTimeout(t); resolve(c); }, reject: (e) => { clearTimeout(t); reject(e); } });
      if (server) return;
      server = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1');
        const w = waiting.get(u.pathname);
        if (!w) { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(page(false, 'Este enlace ya no está activo. Vuelve a Burned.')); return; }
        const code = u.searchParams.get('code');
        const err = u.searchParams.get('error_description') || u.searchParams.get('error');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page(!!code, code ? 'Ya puedes cerrar esta pestaña y volver a Burned.' : (err || 'Inicio cancelado')));
        waiting.delete(u.pathname); stopIfIdle();
        code ? w.resolve(code) : w.reject(new Error(err || 'Cancelado'));
      });
      server.on('error', (e) => { for (const w of waiting.values()) w.reject(new Error('No se pudo abrir el puerto local: ' + e.message)); waiting.clear(); server = null; });
      server.listen(callbackPort, '127.0.0.1');
    });
  }
  function stopIfIdle() { if (server && !waiting.size) { server.close(); server = null; } }
  const redirectFor = (route) => `http://127.0.0.1:${callbackPort}${route}`;
  function pkce() { const verifier = b64url(crypto.randomBytes(48)); return { verifier, challenge: b64url(crypto.createHash('sha256').update(verifier).digest()) }; }
  async function exchange(code, verifier) { setSession(await authJson('POST', 'token?grant_type=pkce', { auth_code: code, code_verifier: verifier })); }
  async function googleFlow() {
    if (!openExternal) throw new Error('No disponible');
    const { verifier, challenge } = pkce();
    const got = waitFor('/callback', 5);
    await new Promise((r) => setTimeout(r, 50));
    openExternal(`${config.url}/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(redirectFor('/callback'))}&code_challenge=${challenge}&code_challenge_method=s256`);
    await exchange(await got, verifier);
  }
  async function anonFetch(p, body) {
    const r = await fetchImpl(config.url + p, { method: 'POST', headers: { apikey: config.anon, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(authMsg(j, r.status));
    return j;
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
  function account() { return session ? { user: session.user, anon: session.anon, name: session.name || '', email: session.email } : null; }
  let pendingSignup = null;
  const ops = {
    account: async () => account(),
    available: async ({ usuario }) => anonFetch('/rest/v1/rpc/usuario_libre', { u: String(usuario || '') }),
    signup: async (args) => {
      const { usuario, email, clave } = checkSignup(args);
      if (!(await anonFetch('/rest/v1/rpc/usuario_libre', { u: usuario }))) throw new Error('Ese nombre de usuario ya está cogido');
      const { verifier, challenge } = pkce();
      const j = await authJson('POST', `signup?redirect_to=${encodeURIComponent(redirectFor('/confirmado'))}`, { email, password: clave, data: { username: usuario }, code_challenge: challenge, code_challenge_method: 's256' });
      if (j.access_token) { setSession(j); return { done: true, account: account() }; }
      pendingSignup = { email, verifier };
      waitFor('/confirmado', 60).then((code) => exchange(code, verifier)).catch(() => {});
      return { pending: true, email };
    },
    verify: async ({ email, codigo }) => {
      setSession(await authJson('POST', 'verify', { type: 'signup', email: String(email || '').trim().toLowerCase(), token: String(codigo || '').trim() }));
      pendingSignup = null; return account();
    },
    resend: async ({ email }) => { await authJson('POST', `resend?redirect_to=${encodeURIComponent(redirectFor('/confirmado'))}`, { type: 'signup', email: String(email || '').trim().toLowerCase() }); return true; },
    login: async ({ usuario, clave }) => {
      const u = String(usuario || '').trim();
      if (u.includes('@')) setSession(await authJson('POST', 'token?grant_type=password', { email: u.toLowerCase(), password: String(clave || '') }));
      else setSession(await anonFetch('/functions/v1/burned-login', { usuario: u.toLowerCase(), clave: String(clave || '') }));
      return account();
    },
    recover: async ({ email }) => { await authJson('POST', 'recover', { email: String(email || '').trim().toLowerCase() }); return true; },
    reset: async ({ email, codigo, clave }) => {
      const c = String(clave || '');
      if (c.length < 8 || !/[a-zA-Z]/.test(c) || !/\d/.test(c)) throw new Error('La contraseña necesita al menos 8 caracteres, con letras y números');
      setSession(await authJson('POST', 'verify', { type: 'recovery', email: String(email || '').trim().toLowerCase(), token: String(codigo || '').trim() }));
      await authJson('PUT', 'user', { password: c }, session.access);
      return account();
    },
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

module.exports = { loadConfig, createCloud, checkSignup };
