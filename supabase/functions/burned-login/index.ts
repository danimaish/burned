// Entrar con nombre de usuario: busca el email en el servidor (sin exponerlo) y pide la sesión a Supabase Auth.
import { createClient } from "jsr:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const BAD = { error: "invalid_grant", error_description: "Invalid login credentials" };

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  let body: { usuario?: string; clave?: string };
  try { body = await req.json(); } catch { return json(400, BAD); }
  const usuario = String(body.usuario ?? "").trim().toLowerCase();
  const clave = String(body.clave ?? "");
  if (!/^[a-z0-9_.-]{3,30}$/.test(usuario) || !clave) return json(400, BAD);

  const { data: perfil } = await admin.from("perfiles").select("user_id").eq("usuario", usuario).maybeSingle();
  if (!perfil) return json(400, BAD);
  const { data: u } = await admin.auth.admin.getUserById(perfil.user_id);
  const email = u?.user?.email;
  if (!email) return json(400, BAD);

  const apikey = req.headers.get("apikey") ?? Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const fwd = req.headers.get("x-forwarded-for") ?? "";
  const r = await fetch(`${URL_}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey, "Content-Type": "application/json", ...(fwd ? { "X-Forwarded-For": fwd } : {}) },
    body: JSON.stringify({ email, password: clave }),
  });
  return new Response(await r.text(), { status: r.status, headers: { "Content-Type": "application/json" } });
});
