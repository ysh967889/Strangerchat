-- =====================================================================
-- ADMIN MODERATION (supabase-setup.sql ke BAAD run karein; dobara run karna safe hai)
-- Admin banane ke liye (apna user id auth.users se dekhein):
--   insert into public.stranger_admins (user_id) values ('<YOUR-USER-UUID>');
-- =====================================================================

-- 1) Admin list: browser se koi nahi padh/likh sakta, sirf SQL editor / functions
create table if not exists public.stranger_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.stranger_admins enable row level security;
revoke all on public.stranger_admins from anon, authenticated;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.stranger_admins where user_id = auth.uid())
$$;
revoke execute on function public.is_admin() from public, anon;
grant execute on function public.is_admin() to authenticated;

-- 2) Message hide + report snapshot (user message delete kar de to bhi evidence rahe)
alter table public.stranger_room_msgs add column if not exists hidden boolean not null default false;

alter table public.stranger_room_reports
  add column if not exists msg_ref bigint,
  add column if not exists msg_content text,
  add column if not exists msg_room int,
  add column if not exists status text not null default 'open',
  add column if not exists reviewed_by uuid,
  add column if not exists reviewed_at timestamptz;
alter table public.stranger_room_reports drop constraint if exists stranger_room_reports_status_check;
alter table public.stranger_room_reports add constraint stranger_room_reports_status_check
  check (status in ('open','dismissed','actioned'));
update public.stranger_room_reports set msg_ref = message_id where msg_ref is null;

-- hidden message normal users ko nahi dikhta
drop policy if exists srm_read on public.stranger_room_msgs;
create policy srm_read on public.stranger_room_msgs for select to authenticated using (
  not hidden and exists (select 1 from public.stranger_users u where u.id = auth.uid() and not u.banned));

-- 3) Live hide: function event insert karta hai, open rooms se bubble turant hat jata hai
create table if not exists public.stranger_mod_events (
  id bigserial primary key,
  msg_id bigint not null,
  created_at timestamptz not null default now()
);
alter table public.stranger_mod_events enable row level security;
drop policy if exists sme_read on public.stranger_mod_events;
create policy sme_read on public.stranger_mod_events for select to authenticated using (true);
revoke all on public.stranger_mod_events from anon, authenticated;
grant select on public.stranger_mod_events to authenticated;
do $$ begin alter publication supabase_realtime add table public.stranger_mod_events;
exception when duplicate_object then null; end $$;

-- 4) Audit log (kisne kya kiya)
create table if not exists public.stranger_mod_log (
  id bigserial primary key,
  admin_id uuid not null,
  action text not null,
  target_user uuid,
  target_msg bigint,
  created_at timestamptz not null default now()
);
alter table public.stranger_mod_log enable row level security;
revoke all on public.stranger_mod_log from anon, authenticated;

-- 5) Report function: snapshot save + auto-ban sirf OPEN reports par
create or replace function public.report_room_msg(p_msg bigint)
returns void language plpgsql security definer set search_path = public as $$
declare m public.stranger_room_msgs%rowtype; cnt int;
begin
  if auth.uid() is null then raise exception 'not_logged_in'; end if;
  select * into m from public.stranger_room_msgs where id = p_msg;
  if not found or m.sender_id = auth.uid() then raise exception 'invalid_report'; end if;

  insert into public.stranger_room_reports (reporter, reported, message_id, msg_ref, msg_content, msg_room)
  values (auth.uid(), m.sender_id, p_msg, p_msg, m.content, m.room_id)
  on conflict do nothing;

  select count(distinct reporter) into cnt
  from public.stranger_room_reports where reported = m.sender_id and status = 'open';
  if cnt >= 3 then
    update public.stranger_users set banned = true where id = m.sender_id;
  end if;
end $$;
revoke execute on function public.report_room_msg(bigint) from public, anon;
grant execute on function public.report_room_msg(bigint) to authenticated;

-- 6) Admin RPCs (har function ke andar is_admin() check hota hai)
create or replace function public.admin_reports(p_status text default 'open')
returns table (message_id bigint, room_id int, content text, user_id uuid, username text,
               banned boolean, hidden boolean, deleted boolean, reports int, last_reported timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  return query
  select r.msg_ref, max(r.msg_room), max(coalesce(m.content, r.msg_content)), r.reported, u.username, u.banned,
         coalesce(bool_or(m.hidden), false), (m.id is null), count(*)::int, max(r.created_at)
  from public.stranger_room_reports r
  join public.stranger_users u on u.id = r.reported
  left join public.stranger_room_msgs m on m.id = r.msg_ref
  where r.status = p_status
  group by r.msg_ref, r.reported, u.username, u.banned, m.id
  order by max(r.created_at) desc
  limit 100;
end $$;

create or replace function public.admin_review(p_message bigint, p_reported uuid, p_action text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  if p_action not in ('dismiss','hide','unhide','delete') then raise exception 'bad_action'; end if;

  if p_action = 'unhide' then
    update public.stranger_room_msgs set hidden = false where id = p_message;
  else
    if p_action = 'hide' then
      update public.stranger_room_msgs set hidden = true where id = p_message;
      insert into public.stranger_mod_events (msg_id) values (p_message);
    end if;
    update public.stranger_room_reports
       set status = case when p_action = 'dismiss' then 'dismissed' else 'actioned' end,
           reviewed_by = auth.uid(), reviewed_at = now()
     where reported = p_reported and msg_ref is not distinct from p_message and status = 'open';
    if p_action = 'delete' then
      delete from public.stranger_room_msgs where id = p_message;  -- realtime DELETE sabko pahunchta hai
    end if;
  end if;

  insert into public.stranger_mod_log (admin_id, action, target_user, target_msg)
  values (auth.uid(), p_action, p_reported, p_message);
end $$;

create or replace function public.admin_set_ban(p_user uuid, p_banned boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  if p_user = auth.uid() or exists (select 1 from public.stranger_admins where user_id = p_user) then
    raise exception 'cannot_ban_admin';
  end if;
  update public.stranger_users set banned = p_banned where id = p_user;
  -- ban par reports "actioned"; unban par purane open reports dismiss, taaki auto-ban turant dobara na lage
  update public.stranger_room_reports
     set status = case when p_banned then 'actioned' else 'dismissed' end,
         reviewed_by = auth.uid(), reviewed_at = now()
   where reported = p_user and status = 'open';
  insert into public.stranger_mod_log (admin_id, action, target_user)
  values (auth.uid(), case when p_banned then 'ban' else 'unban' end, p_user);
end $$;

create or replace function public.admin_users(p_query text default '', p_only_banned boolean default false)
returns table (user_id uuid, username text, banned boolean, created_at timestamptz, open_reports int, msgs int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  return query
  select u.id, u.username, u.banned, u.created_at,
         (select count(*)::int from public.stranger_room_reports r where r.reported = u.id and r.status = 'open'),
         (select count(*)::int from public.stranger_room_msgs m where m.sender_id = u.id)
  from public.stranger_users u
  where (p_query = '' or u.username ilike '%' || p_query || '%')
    and (not p_only_banned or u.banned)
  order by u.banned desc, 5 desc, u.created_at desc
  limit 50;
end $$;

revoke execute on function public.admin_reports(text), public.admin_review(bigint, uuid, text),
  public.admin_set_ban(uuid, boolean), public.admin_users(text, boolean) from public, anon;
grant execute on function public.admin_reports(text), public.admin_review(bigint, uuid, text),
  public.admin_set_ban(uuid, boolean), public.admin_users(text, boolean) to authenticated;
