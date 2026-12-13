-- Burned: grupos compartidos. Pega todo esto en Supabase > SQL Editor y pulsa Run.

create table if not exists public.grupos (
  id uuid primary key default gen_random_uuid(),
  codigo text unique not null default upper(substr(md5(random()::text), 1, 6)),
  nombre text not null,
  creado_por uuid not null default auth.uid(),
  creado timestamptz not null default now()
);

create table if not exists public.miembros (
  grupo_id uuid references public.grupos(id) on delete cascade,
  user_id uuid not null default auth.uid(),
  nombre text not null,
  unido timestamptz not null default now(),
  primary key (grupo_id, user_id)
);

create table if not exists public.compartido (
  id text not null,
  grupo_id uuid references public.grupos(id) on delete cascade,
  user_id uuid not null default auth.uid(),
  tipo text not null check (tipo in ('team','match','resumen')),
  datos jsonb not null,
  actualizado timestamptz not null default now(),
  primary key (grupo_id, user_id, tipo, id)
);

alter table public.grupos enable row level security;
alter table public.miembros enable row level security;
alter table public.compartido enable row level security;

create or replace function public.es_miembro(g uuid) returns boolean
language sql security definer stable set search_path = public as
$$ select exists(select 1 from miembros where grupo_id = g and user_id = auth.uid()) $$;

drop policy if exists "ver mis grupos" on public.grupos;
create policy "ver mis grupos" on public.grupos for select using (public.es_miembro(id));

drop policy if exists "ver miembros" on public.miembros;
create policy "ver miembros" on public.miembros for select using (public.es_miembro(grupo_id));
drop policy if exists "salir" on public.miembros;
create policy "salir" on public.miembros for delete using (user_id = auth.uid());
drop policy if exists "cambiar mi nombre" on public.miembros;
create policy "cambiar mi nombre" on public.miembros for update using (user_id = auth.uid());

drop policy if exists "leer del grupo" on public.compartido;
create policy "leer del grupo" on public.compartido for select using (public.es_miembro(grupo_id));
drop policy if exists "escribir lo mio" on public.compartido;
create policy "escribir lo mio" on public.compartido for insert with check (user_id = auth.uid() and public.es_miembro(grupo_id));
drop policy if exists "actualizar lo mio" on public.compartido;
create policy "actualizar lo mio" on public.compartido for update using (user_id = auth.uid());
drop policy if exists "borrar lo mio" on public.compartido;
create policy "borrar lo mio" on public.compartido for delete using (user_id = auth.uid());

-- Crear un grupo y entrar en él
create or replace function public.crear_grupo(p_nombre text, p_mi_nombre text) returns public.grupos
language plpgsql security definer set search_path = public as $$
declare g grupos;
begin
  if auth.uid() is null then raise exception 'sin sesión'; end if;
  insert into grupos(nombre, creado_por) values (left(p_nombre, 60), auth.uid()) returning * into g;
  insert into miembros(grupo_id, user_id, nombre) values (g.id, auth.uid(), left(p_mi_nombre, 40));
  return g;
end $$;

-- Unirse con el código que te pasa un compañero
create or replace function public.unirse(p_codigo text, p_mi_nombre text) returns public.grupos
language plpgsql security definer set search_path = public as $$
declare g grupos;
begin
  if auth.uid() is null then raise exception 'sin sesión'; end if;
  select * into g from grupos where codigo = upper(trim(p_codigo));
  if g.id is null then raise exception 'Ese código no existe'; end if;
  insert into miembros(grupo_id, user_id, nombre) values (g.id, auth.uid(), left(p_mi_nombre, 40))
    on conflict (grupo_id, user_id) do update set nombre = excluded.nombre;
  return g;
end $$;

grant execute on function public.crear_grupo(text, text) to authenticated;
grant execute on function public.unirse(text, text) to authenticated;

-- Permisos (los proyectos nuevos de Supabase no los dan por defecto)
grant usage on schema public to authenticated;
grant select on public.grupos to authenticated;
grant select, update, delete on public.miembros to authenticated;
grant select, insert, update, delete on public.compartido to authenticated;
revoke all on public.grupos, public.miembros, public.compartido from anon;
revoke execute on function public.crear_grupo(text, text) from anon, public;
revoke execute on function public.unirse(text, text) from anon, public;
revoke execute on function public.es_miembro(uuid) from anon, public;
grant execute on function public.es_miembro(uuid) to authenticated;

-- Cuentas: copia de todos los datos de cada usuario
create table if not exists public.datos_usuario (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  tipo text not null check (tipo in ('matches','teams','pc','sessions','cfg')),
  contenido jsonb not null,
  actualizado timestamptz not null default now(),
  primary key (user_id, tipo)
);
alter table public.datos_usuario enable row level security;
drop policy if exists "mis datos" on public.datos_usuario;
create policy "mis datos" on public.datos_usuario for all
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update, delete on public.datos_usuario to authenticated;
revoke all on public.datos_usuario from anon;

-- Nombres de usuario únicos (se rellenan al registrarse con data.username)
create table if not exists public.perfiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  usuario text unique check (usuario is null or usuario ~ '^[a-z0-9_.-]{3,30}$'),
  creado timestamptz not null default now()
);
alter table public.perfiles enable row level security;
drop policy if exists "mi perfil" on public.perfiles;
create policy "mi perfil" on public.perfiles for select using (user_id = (select auth.uid()));
grant select on public.perfiles to authenticated;
revoke all on public.perfiles from anon;

create or replace function public.nuevo_usuario() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.perfiles(user_id, usuario)
  values (new.id, lower(nullif(trim(new.raw_user_meta_data->>'username'), '')));
  return new;
end $$;
revoke execute on function public.nuevo_usuario() from anon, authenticated, public;

drop trigger if exists burned_nuevo_usuario on auth.users;
create trigger burned_nuevo_usuario after insert on auth.users
  for each row execute function public.nuevo_usuario();

create or replace function public.usuario_libre(u text) returns boolean
language sql security definer stable set search_path = public as
$$ select lower(trim(u)) ~ '^[a-z0-9_.-]{3,30}$' and not exists(select 1 from public.perfiles where usuario = lower(trim(u))) $$;
grant execute on function public.usuario_libre(text) to anon, authenticated;
