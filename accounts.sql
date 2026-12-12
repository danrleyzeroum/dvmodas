begin;
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.logins_quadrinhos (
  id uuid primary key default gen_random_uuid(),
  usuario text not null, usuario_normalizado text not null, senha_hash text not null
);
alter table public.logins_quadrinhos
  add column if not exists role text default 'user',
  add column if not exists vip_ate timestamptz,
  add column if not exists created_at timestamptz default now(),
  add column if not exists ultimo_acesso timestamptz,
  add column if not exists favoritos jsonb default '[]',
  add column if not exists progresso jsonb default '{}';
create unique index if not exists qia_usuario on public.logins_quadrinhos(usuario_normalizado);
create table if not exists public.qia_sessions (
  token_hash text primary key,
  login text references public.logins_quadrinhos(usuario_normalizado) on delete cascade,
  expires_at timestamptz not null default now() + interval '30 days'
);
alter table public.logins_quadrinhos enable row level security;
alter table public.qia_sessions enable row level security;
revoke all on public.logins_quadrinhos, public.qia_sessions from public, anon, authenticated;

-- Only a confirmed Supabase Auth owner may claim the reserved name.
create or replace function public.qia_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select from auth.users where id=auth.uid()
    and lower(email)='danrleyzeroum@gmail.com' and email_confirmed_at is not null)
$$;

-- Public previews and counts replace direct public SELECT.
alter table public.qia_paginas enable row level security;
drop policy if exists qia_read_gate on public.qia_paginas;
create policy qia_read_gate on public.qia_paginas as restrictive for select
  to anon, authenticated using (public.qia_owner());
drop policy if exists qia_owner_read on public.qia_paginas;
create policy qia_owner_read on public.qia_paginas for select to authenticated using (public.qia_owner());

create or replace function public.qia_portal(op text, args jsonb default '{}', token text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare
  free_access constant boolean := true;
  owner_name constant text := 'danrleyzeroum@gmail.com';
  username text := btrim(args->>'usuario');
  login_name text := lower(username);
  pwd text := args->>'hash';
  session_key text := encode(digest(token,'sha256'),'hex');
  account logins_quadrinhos%rowtype;

begin
  if op='counts' then
    return (select coalesce(jsonb_object_agg(c.id,c.n),'{}') from
      (select quadrinho_id as id,count(*) n from qia_paginas group by quadrinho_id) c);
  elsif op='preview' then
    return (select coalesce(jsonb_agg(p),'[]') from
      (select imagem_url from qia_paginas where quadrinho_id::text=args->>'comic' order by numero limit 2) p);
  elsif op in ('list','renew','remove','delete') then
    if not qia_owner() then raise exception 'Acesso administrativo necessário.'; end if;
    if op <> 'list' then
      if login_name=owner_name then raise exception 'Conta protegida.'; end if;
      if op='delete' then
        delete from logins_quadrinhos where usuario_normalizado=login_name and role <> 'admin';
      else
        update logins_quadrinhos set vip_ate=case when op='renew'
          then greatest(now(),vip_ate)+interval '30 days' end
          where usuario_normalizado=login_name and role <> 'admin';
      end if;
      if not found then raise exception 'Conta protegida ou inexistente.'; end if;
    end if;
    return (select coalesce(jsonb_agg(u order by u.created_at desc),'[]') from
      (select usuario,usuario_normalizado,role,vip_ate,created_at,ultimo_acesso from logins_quadrinhos) u);
  elsif op in ('login','register') then
    if username is null or length(username) not between 3 and 80 or username ~ '[[:space:][:cntrl:]]'
      or pwd is null or pwd !~ '^[a-f0-9]{64}$' then raise exception 'Dados inválidos.'; end if;
    if login_name=owner_name then
      if not qia_owner() then raise exception 'Confirme o acesso pelo Supabase Auth.'; end if;
      insert into logins_quadrinhos(usuario,usuario_normalizado,senha_hash,role,vip_ate)
        values(username,login_name,crypt(pwd,gen_salt('bf',10)),'admin','2099-12-31T23:59:59Z')
        on conflict(usuario_normalizado) do update set role='admin',vip_ate=excluded.vip_ate,senha_hash=excluded.senha_hash;
    elsif op='register' then
      insert into logins_quadrinhos(usuario,usuario_normalizado,senha_hash,role)
        values(username,login_name,crypt(pwd,gen_salt('bf',10)),'user')
        on conflict(usuario_normalizado) do nothing;
      if not found then raise exception 'Este usuário já existe.'; end if;
    else
      select * into account from logins_quadrinhos where usuario_normalizado=login_name;
      if not found or account.senha_hash is null or
        (case when account.senha_hash ~ '^[a-f0-9]{64}$' then pwd
          else crypt(pwd,account.senha_hash) end) is distinct from account.senha_hash
        then raise exception 'Usuário ou senha incorretos.'; end if;
      if account.senha_hash=pwd then
        update logins_quadrinhos set senha_hash=crypt(pwd,gen_salt('bf',10)) where usuario_normalizado=login_name;
      end if;
    end if;
    update logins_quadrinhos set ultimo_acesso=now() where usuario_normalizado=login_name returning * into account;
    token := encode(gen_random_bytes(32),'hex');
    delete from qia_sessions where expires_at <= now();
    insert into qia_sessions(token_hash,login) values(encode(digest(token,'sha256'),'hex'),login_name);
  elsif op='logout' then
    delete from qia_sessions where token_hash=session_key;
    return '{}';
  else
    select u.* into account from logins_quadrinhos u join qia_sessions s on s.login=u.usuario_normalizado
      where s.token_hash=session_key and s.expires_at>now();
    if not found or (account.usuario_normalizado=owner_name and not qia_owner()) then
      raise exception 'Sessão expirada.' using errcode='PT401';
    end if;
    if op='pages' then
      if not (free_access or coalesce(account.role='admin',false) or account.usuario_normalizado=owner_name
          or coalesce(account.vip_ate>now(),false)) then raise exception 'Acesso VIP necessário.'; end if;
      return (select coalesce(jsonb_agg(p order by numero),'[]') from qia_paginas p where quadrinho_id::text=args->>'comic');
    elsif op='sync' then
      if jsonb_typeof(args->'favoritos')='array' then
        update logins_quadrinhos set favoritos=args->'favoritos' where usuario_normalizado=account.usuario_normalizado;
      end if;
      if jsonb_typeof(args->'progresso')='object' then
        update logins_quadrinhos set progresso=args->'progresso' where usuario_normalizado=account.usuario_normalizado;
      end if;
      return '{}';
    elsif op is distinct from 'session' then raise exception 'Operação inválida.'; end if;
  end if;
  return jsonb_build_object('usuario',account.usuario,'usuario_normalizado',account.usuario_normalizado,
    'role',account.role,'vip_ate',account.vip_ate,'favoritos',account.favoritos,'progresso',account.progresso,
    'free_access',free_access,'token',token);
end $$;
commit;
