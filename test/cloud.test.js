'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCloud, loadConfig } = require('../src/cloud');

function fakeFetch() {
  const calls = [];
  let n = 0;
  const f = async (url, opt) => {
    calls.push({ url, opt });
    const json = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
    if (url.includes('/auth/v1/signup')) return json(200, { access_token: 'tok' + (++n), refresh_token: 'r', expires_in: 3600, user: { id: 'u1' } });
    if (url.includes('/auth/v1/token')) return json(200, { access_token: 'tok' + (++n), refresh_token: 'r2', expires_in: 3600, user: { id: 'u1' } });
    if (url.includes('/rest/v1/grupos')) return json(200, [{ id: 'g1', codigo: 'ABC123', nombre: 'G' }]);
    if (url.includes('/rest/v1/compartido')) return json(201, null);
    return json(404, { message: 'no' });
  };
  f.calls = calls;
  return f;
}

test('inicia sesión anónima una vez y la reutiliza', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'burned-'));
  const f = fakeFetch();
  const c = createCloud({ config: { url: 'https://x.supabase.co', anon: 'anon' }, sessionFile: path.join(dir, 'nube.json'), fetchImpl: f });
  const g = await c.call('groups');
  assert.equal(g[0].codigo, 'ABC123');
  await c.call('groups');
  assert.equal(f.calls.filter(x => x.url.includes('signup')).length, 1);
  const rest = f.calls.find(x => x.url.includes('/rest/v1/grupos'));
  assert.equal(rest.opt.headers.Authorization, 'Bearer tok1');
  assert.equal(rest.opt.headers.apikey, 'anon');
  assert.equal(c.me(), 'u1');
  // la sesión sobrevive a un reinicio
  const f2 = fakeFetch();
  const c2 = createCloud({ config: { url: 'https://x.supabase.co', anon: 'anon' }, sessionFile: path.join(dir, 'nube.json'), fetchImpl: f2 });
  await c2.call('groups');
  assert.equal(f2.calls.filter(x => x.url.includes('/auth/')).length, 0);
});

test('compartir hace upsert', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'burned-'));
  const f = fakeFetch();
  const c = createCloud({ config: { url: 'https://x.supabase.co', anon: 'anon' }, sessionFile: path.join(dir, 'nube.json'), fetchImpl: f });
  await c.call('put', { grupo: 'g1', tipo: 'team', id: 't1', datos: { name: 'x' } });
  const p = f.calls.find(x => x.url.endsWith('/rest/v1/compartido'));
  assert.match(p.opt.headers.Prefer, /merge-duplicates/);
  assert.equal(JSON.parse(p.opt.body).grupo_id, 'g1');
});

test('solo acepta URLs de Supabase', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'burned-'));
  fs.writeFileSync(path.join(dir, 'cloud-config.json'), JSON.stringify({ url: 'https://evil.example.com', anon: 'k' }));
  assert.equal(loadConfig(dir), null);
  fs.writeFileSync(path.join(dir, 'cloud-config.json'), JSON.stringify({ url: 'https://abc.supabase.co/', anon: 'k' }));
  assert.deepEqual(loadConfig(dir), { url: 'https://abc.supabase.co', anon: 'k' });
});

test('valida el registro', () => {
  const { checkSignup, toEmail } = require('../src/cloud');
  assert.deepEqual(checkSignup({ usuario: 'Dani_VGC', clave: 'abcd1234' }), { usuario: 'dani_vgc', clave: 'abcd1234' });
  assert.throws(() => checkSignup({ usuario: 'a', clave: 'abcd1234' }));
  assert.throws(() => checkSignup({ usuario: 'dani', clave: 'abcdefgh' }));
  assert.equal(toEmail('Dani'), 'dani@usuarios.burned.app');
});

test('login con Google usa PKCE y un callback local', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'burned-'));
  const calls = [];
  const fetchImpl = async (url, opt) => {
    calls.push({ url, body: opt.body });
    return { ok: true, status: 200, json: async () => ({ access_token: 'g', refresh_token: 'r', expires_in: 3600, user: { id: 'ug', email: 'dani@gmail.com', is_anonymous: false } }) };
  };
  let opened = '';
  const openExternal = (u) => { opened = u; const cb = new URL(u).searchParams.get('redirect_to'); require('http').get(cb + '?code=abc', (res) => res.resume()); };
  const c = createCloud({ config: { url: 'https://x.supabase.co', anon: 'anon' }, sessionFile: path.join(dir, 'nube.json'), fetchImpl, openExternal, callbackPort: 53999 });
  const acc = await c.call('google');
  assert.match(opened, /provider=google/);
  assert.match(opened, /code_challenge_method=s256/);
  const tok = calls.find((x) => x.url.includes('grant_type=pkce'));
  assert.equal(JSON.parse(tok.body).auth_code, 'abc');
  assert.ok(JSON.parse(tok.body).code_verifier.length >= 43);
  assert.equal(acc.anon, false);
  assert.equal(acc.email, 'dani@gmail.com');
});

test('registro con usuario inicia sesión directamente', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'burned-'));
  const calls = [];
  const fetchImpl = async (url, opt) => {
    calls.push({ url, body: opt.body });
    const ok = (b) => ({ ok: true, status: 200, json: async () => b, text: async () => JSON.stringify(b) });
    if (url.includes('usuario_libre')) return ok(true);
    if (url.includes('/auth/v1/signup')) return ok({ access_token: 'a', refresh_token: 'r', expires_in: 3600, user: { id: 'nu', email: 'dani@usuarios.burned.app', user_metadata: { username: 'dani' } } });
    return ok({});
  };
  const c = createCloud({ config: { url: 'https://x.supabase.co', anon: 'anon' }, sessionFile: path.join(dir, 'nube.json'), fetchImpl });
  const acc = await c.call('signup', { usuario: 'Dani', clave: 'abcd1234' });
  assert.equal(acc.name, 'dani');
  assert.equal(acc.anon, false);
  const su = calls.find((x) => x.url.includes('/auth/v1/signup'));
  assert.equal(JSON.parse(su.body).email, 'dani@usuarios.burned.app');
});
