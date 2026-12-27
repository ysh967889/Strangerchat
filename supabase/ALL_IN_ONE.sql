-- ALL-IN-ONE: SIRF NAYE, KHALI Supabase project ke liye.
-- Live database par MAT chalayein: isme DROP commands hain.


-- ################ 01_setup.sql ################
-- =====================================================================
-- Stranger Chat: sirf GROUP ROOMS (1-on-1 hata diya gaya hai)
-- Ye SQL dobara run karne par bhi safe hai (idempotent).
-- =====================================================================

-- ============ 1) PURANA 1-ON-1 HISSA HATAO ============
drop function if exists public.start_search(text[]);
drop function if exists public.leave_chat(uuid);
drop function if exists public.report_chat(uuid, text);
drop table if exists public.stranger_msgs cascade;
drop table if exists public.stranger_chats cascade;
drop table if exists public.stranger_queue cascade;
drop table if exists public.stranger_blocks cascade;
drop table if exists public.stranger_reports cascade;

-- ============ 2) USERS ============
create table if not exists public.stranger_users (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique not null check (username ~ '^[a-z0-9_]{3,20}$'),
  country_code text check (country_code ~ '^[A-Z]{2}$'),
  interests text[] not null default '{}',
  age_confirmed boolean not null default false,
  banned boolean not null default false,
  created_at timestamptz not null default now()
);

-- ============ 3) ROOMS + MESSAGES + REPORTS ============
create table if not exists public.stranger_rooms (
  id int primary key,
  name text not null
);
insert into public.stranger_rooms (id, name) values
  (1, 'General'), (2, 'International'), (3, 'Pakistani')
on conflict (id) do update set name = excluded.name;

create table if not exists public.stranger_room_msgs (
  id bigserial primary key,
  room_id int not null references public.stranger_rooms(id),
  sender_id uuid not null references public.stranger_users(id) on delete cascade,
  content text not null check (char_length(content) between 1 and 300),
  created_at timestamptz not null default now()
);
create index if not exists stranger_room_msgs_idx on public.stranger_room_msgs (room_id, id desc);

create table if not exists public.stranger_room_reports (
  id bigserial primary key,
  reporter uuid not null references public.stranger_users(id) on delete cascade,
  reported uuid not null references public.stranger_users(id) on delete cascade,
  message_id bigint references public.stranger_room_msgs(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists stranger_room_reports_once
  on public.stranger_room_reports (reporter, message_id);

-- ============ 4) RLS ============
alter table public.stranger_users        enable row level security;
alter table public.stranger_rooms        enable row level security;
alter table public.stranger_room_msgs    enable row level security;
alter table public.stranger_room_reports enable row level security;

drop policy if exists su_read on public.stranger_users;
create policy su_read on public.stranger_users for select to authenticated using (true);
drop policy if exists su_insert on public.stranger_users;
create policy su_insert on public.stranger_users for insert to authenticated
  with check (id = auth.uid());
drop policy if exists su_update on public.stranger_users;
create policy su_update on public.stranger_users for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists sr_read on public.stranger_rooms;
create policy sr_read on public.stranger_rooms for select to authenticated using (true);

-- banned user room ke messages nahi padh sakta, na likh sakta hai
drop policy if exists srm_read on public.stranger_room_msgs;
create policy srm_read on public.stranger_room_msgs for select to authenticated using (
  exists (select 1 from public.stranger_users u where u.id = auth.uid() and not u.banned));

drop policy if exists srm_insert on public.stranger_room_msgs;
create policy srm_insert on public.stranger_room_msgs for insert to authenticated with check (
  sender_id = auth.uid() and exists (
    select 1 from public.stranger_users u
    where u.id = auth.uid() and not u.banned and u.age_confirmed));

-- user sirf apna message delete kar sake
drop policy if exists srm_delete on public.stranger_room_msgs;
create policy srm_delete on public.stranger_room_msgs for delete to authenticated
  using (sender_id = auth.uid());
-- stranger_room_reports par koi policy nahi: sirf report_room_msg function se insert

-- ============ 5) GRANTS (least privilege) ============
revoke all on public.stranger_users, public.stranger_rooms, public.stranger_room_msgs,
  public.stranger_room_reports from anon;
revoke all on public.stranger_users, public.stranger_rooms, public.stranger_room_msgs,
  public.stranger_room_reports from authenticated;

grant select, insert on public.stranger_users to authenticated;
grant update (interests, country_code) on public.stranger_users to authenticated;
grant select on public.stranger_rooms to authenticated;
grant select, insert, delete on public.stranger_room_msgs to authenticated;
grant usage, select on sequence public.stranger_room_msgs_id_seq to authenticated;

-- ============ 6) REPORT FUNCTION ============
-- Ek user ek message ko ek hi baar report kar sakta hai.
-- Kisi user ke messages par 3 alag logon ki report aaye to auto-ban.
create or replace function public.report_room_msg(p_msg bigint)
returns void language plpgsql security definer set search_path = public as $$
declare m public.stranger_room_msgs%rowtype; cnt int;
begin
  if auth.uid() is null then raise exception 'not_logged_in'; end if;

  select * into m from public.stranger_room_msgs where id = p_msg;
  if not found or m.sender_id = auth.uid() then raise exception 'invalid_report'; end if;

  insert into public.stranger_room_reports (reporter, reported, message_id)
  values (auth.uid(), m.sender_id, p_msg)
  on conflict do nothing;

  select count(distinct reporter) into cnt
  from public.stranger_room_reports where reported = m.sender_id;

  if cnt >= 3 then
    update public.stranger_users set banned = true where id = m.sender_id;
  end if;
end $$;

revoke execute on function public.report_room_msg(bigint) from public, anon;
grant execute on function public.report_room_msg(bigint) to authenticated;

-- ============ 7) REALTIME ============
do $$ begin alter publication supabase_realtime add table public.stranger_room_msgs;
exception when duplicate_object then null; end $$;

-- =====================================================================
-- 8) SETTINGS: username + appearance (font, name color, flag)
-- Ye section bhi dobara run kar sakte hain (idempotent).
-- =====================================================================
alter table public.stranger_users
  add column if not exists font_key text not null default 'tahoma',
  add column if not exists name_color text not null default '#05689a',
  add column if not exists show_flag boolean not null default true;

alter table public.stranger_users drop constraint if exists stranger_users_font_key_check;
alter table public.stranger_users add constraint stranger_users_font_key_check
  check (font_key in ('tahoma','verdana','georgia','palatino','trebuchet','courier','impact','comic'));

alter table public.stranger_users drop constraint if exists stranger_users_name_color_check;
alter table public.stranger_users add constraint stranger_users_name_color_check
  check (name_color ~ '^#[0-9a-fA-F]{6}$');

-- user apna username aur appearance badal sake (RLS: sirf apna row, policy su_update)
grant update (username, interests, country_code, font_key, name_color, show_flag)
  on public.stranger_users to authenticated;

-- dusre users ke screen par bhi turant naya font / username dikhe
do $$ begin alter publication supabase_realtime add table public.stranger_users;
exception when duplicate_object then null; end $$;

-- =====================================================================
-- 9) BIO: interests ki jagah short bio (max 200 characters)
-- =====================================================================
alter table public.stranger_users
  add column if not exists bio text not null default '' check (char_length(bio) <= 200);

grant update (bio) on public.stranger_users to authenticated;



-- ################ 02_admin_moderation.sql ################
-- =====================================================================
-- ADMIN MODERATION (01_setup.sql ke BAAD run karein; dobara run karna safe hai)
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



-- ################ 03_features.sql ################
-- =====================================================================
-- FEATURES: server rate limit, reply, reactions, account delete (mail + code), guest cleanup
-- Order: 01_setup.sql -> 02_admin_moderation.sql -> 03_features.sql. Dobara run karna safe hai.
-- =====================================================================

-- ============ 1) REPLY + SERVER-SIDE RATE LIMIT ============
alter table public.stranger_room_msgs
  add column if not exists reply_to bigint references public.stranger_room_msgs(id) on delete set null,
  add column if not exists reply_uid uuid,
  add column if not exists reply_snippet text;

-- Har user ka send-log: client script bypass nahi kar sakti, aur message delete karke limit evade nahi hoti
create table if not exists public.stranger_send_log (
  user_id uuid primary key references public.stranger_users(id) on delete cascade,
  last_at timestamptz not null,
  win_start timestamptz not null,
  cnt int not null
);
alter table public.stranger_send_log enable row level security;
revoke all on public.stranger_send_log from anon, authenticated;

create or replace function public.msgs_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
declare lg public.stranger_send_log%rowtype; p public.stranger_room_msgs%rowtype; now_ts timestamptz := clock_timestamp();
begin
  -- limit: do messages ke beech 0.6 second, aur 30 second mein max 10 (admins exempt)
  if not exists (select 1 from public.stranger_admins where user_id = new.sender_id) then
    select * into lg from public.stranger_send_log where user_id = new.sender_id for update;
    if found then
      if now_ts - lg.last_at < interval '600 milliseconds' then raise exception 'rate_limited'; end if;
      if now_ts - lg.win_start > interval '30 seconds' then
        lg.win_start := now_ts; lg.cnt := 0;
      elsif lg.cnt >= 10 then
        raise exception 'rate_limited';
      end if;
      update public.stranger_send_log
         set last_at = now_ts, win_start = lg.win_start, cnt = lg.cnt + 1 where user_id = new.sender_id;
    else
      insert into public.stranger_send_log values (new.sender_id, now_ts, now_ts, 1);
    end if;
  end if;

  -- reply: parent usi room ka aur visible ho; snippet server hi banata hai
  if new.reply_to is not null then
    select * into p from public.stranger_room_msgs where id = new.reply_to and room_id = new.room_id and not hidden;
    if found then new.reply_uid := p.sender_id; new.reply_snippet := left(p.content, 80);
    else new.reply_to := null; new.reply_uid := null; new.reply_snippet := null; end if;
  else
    new.reply_uid := null; new.reply_snippet := null;
  end if;
  return new;
end $$;

drop trigger if exists trg_msgs_before_insert on public.stranger_room_msgs;
create trigger trg_msgs_before_insert before insert on public.stranger_room_msgs
  for each row execute function public.msgs_before_insert();

-- Admin hide/delete par un replies ka snippet bhi hata do (hidden text leak na ho)
create or replace function public.admin_review(p_message bigint, p_reported uuid, p_action text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  if p_action not in ('dismiss','hide','unhide','delete') then raise exception 'bad_action'; end if;

  if p_action = 'unhide' then
    update public.stranger_room_msgs set hidden = false where id = p_message;
  else
    if p_action in ('hide','delete') then
      update public.stranger_room_msgs set reply_snippet = null where reply_to = p_message;
    end if;
    if p_action = 'hide' then
      update public.stranger_room_msgs set hidden = true where id = p_message;
      insert into public.stranger_mod_events (msg_id) values (p_message);
    end if;
    update public.stranger_room_reports
       set status = case when p_action = 'dismiss' then 'dismissed' else 'actioned' end,
           reviewed_by = auth.uid(), reviewed_at = now()
     where reported = p_reported and msg_ref is not distinct from p_message and status = 'open';
    if p_action = 'delete' then delete from public.stranger_room_msgs where id = p_message; end if;
  end if;

  insert into public.stranger_mod_log (admin_id, action, target_user, target_msg)
  values (auth.uid(), p_action, p_reported, p_message);
end $$;

-- ============ 2) EMOJI REACTIONS ============
create table if not exists public.stranger_reactions (
  msg_id bigint not null references public.stranger_room_msgs(id) on delete cascade,
  user_id uuid not null references public.stranger_users(id) on delete cascade,
  emoji text not null check (emoji in ('👍','😂','❤️','😮','😢')),
  created_at timestamptz not null default now(),
  primary key (msg_id, user_id, emoji)
);
alter table public.stranger_reactions enable row level security;

drop policy if exists sre_read on public.stranger_reactions;
create policy sre_read on public.stranger_reactions for select to authenticated using (
  exists (select 1 from public.stranger_users u where u.id = auth.uid() and not u.banned));
drop policy if exists sre_insert on public.stranger_reactions;
create policy sre_insert on public.stranger_reactions for insert to authenticated with check (
  user_id = auth.uid()
  and exists (select 1 from public.stranger_users u where u.id = auth.uid() and not u.banned and u.age_confirmed)
  and exists (select 1 from public.stranger_room_msgs m where m.id = msg_id));   -- hidden msg par react nahi
drop policy if exists sre_delete on public.stranger_reactions;
create policy sre_delete on public.stranger_reactions for delete to authenticated using (user_id = auth.uid());

revoke all on public.stranger_reactions from anon, authenticated;
grant select, insert, delete on public.stranger_reactions to authenticated;

create or replace function public.reactions_before_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.stranger_reactions where user_id = new.user_id
        and created_at > now() - interval '10 seconds') >= 15 then
    raise exception 'rate_limited';
  end if;
  return new;
end $$;
drop trigger if exists trg_reactions_before_insert on public.stranger_reactions;
create trigger trg_reactions_before_insert before insert on public.stranger_reactions
  for each row execute function public.reactions_before_insert();

do $$ begin alter publication supabase_realtime add table public.stranger_reactions;
exception when duplicate_object then null; end $$;

-- ============ 3) ACCOUNT DELETE: user mail bheje + ownership code ============
-- User Settings mein "deletion code" banata hai (sirf logged-in account hi bana sakta hai).
-- User wo code + reason aapko mail karta hai; admin panel mein code check karke hi account delete hota hai.
create table if not exists public.stranger_deletion_requests (
  user_id uuid primary key references public.stranger_users(id) on delete cascade,
  code text not null,
  reason text,
  created_at timestamptz not null default now()
);
alter table public.stranger_deletion_requests enable row level security;
revoke all on public.stranger_deletion_requests from anon, authenticated;

create or replace function public.request_account_deletion(p_reason text default '')
returns text language plpgsql security definer set search_path = public as $$
declare c text := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
begin
  if auth.uid() is null then raise exception 'not_logged_in'; end if;
  insert into public.stranger_deletion_requests (user_id, code, reason)
  values (auth.uid(), c, left(coalesce(p_reason, ''), 500))
  on conflict (user_id) do update set code = excluded.code, reason = excluded.reason, created_at = now();
  return c;
end $$;

create or replace function public.admin_deletion_lookup(p_code text)
returns table (user_id uuid, username text, email text, joined timestamptz, requested timestamptz, reason text, expired boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  return query
  select r.user_id, u.username, au.email::text, u.created_at, r.created_at, r.reason,
         r.created_at < now() - interval '7 days'
  from public.stranger_deletion_requests r
  join public.stranger_users u on u.id = r.user_id
  join auth.users au on au.id = r.user_id
  where r.code = upper(trim(p_code));
end $$;

create or replace function public.admin_delete_account(p_code text)
returns void language plpgsql security definer set search_path = public as $$
declare r public.stranger_deletion_requests%rowtype;
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  select * into r from public.stranger_deletion_requests where code = upper(trim(p_code));
  if not found then raise exception 'code_invalid'; end if;
  if r.created_at < now() - interval '7 days' then raise exception 'code_expired'; end if;
  if exists (select 1 from public.stranger_admins where user_id = r.user_id) then raise exception 'cannot_delete_admin'; end if;
  insert into public.stranger_mod_log (admin_id, action, target_user) values (auth.uid(), 'delete_account', r.user_id);
  delete from auth.users where id = r.user_id;   -- stranger_users, messages, reactions sab cascade se hat jate hain
end $$;

-- ============ 4) GUEST CLEANUP ============
alter table public.stranger_users add column if not exists last_seen timestamptz;

create or replace function public.touch_seen() returns void
language sql security definer set search_path = public as $$
  update public.stranger_users set last_seen = now()
  where id = auth.uid() and (last_seen is null or last_seen < now() - interval '1 hour');
$$;
revoke execute on function public.touch_seen() from public, anon;
grant execute on function public.touch_seen() to authenticated;

create or replace function public.cleanup_old_guests(p_days int default 30) returns int
language plpgsql security definer set search_path = public as $$
declare n1 int; n2 int;
begin
  -- 1) guest jo p_days se active nahi (email link nahi, admin nahi)
  with d as (
    delete from auth.users au using public.stranger_users u
    where u.id = au.id and au.is_anonymous and au.email is null
      and coalesce(u.last_seen, u.created_at) < now() - make_interval(days => p_days)
      and not exists (select 1 from public.stranger_admins a where a.user_id = au.id)
    returning 1) select count(*) into n1 from d;
  -- 2) anonymous session jisne profile hi nahi banayi (2 din se purani)
  with d as (
    delete from auth.users au
    where au.is_anonymous and au.email is null and au.created_at < now() - interval '2 days'
      and not exists (select 1 from public.stranger_users u where u.id = au.id)
    returning 1) select count(*) into n2 from d;
  -- 3) chhoti safai
  delete from public.stranger_mod_events where created_at < now() - interval '1 day';
  delete from public.stranger_send_log where last_at < now() - interval '1 day';
  delete from public.stranger_deletion_requests where created_at < now() - interval '30 days';
  return n1 + n2;
end $$;
revoke execute on function public.cleanup_old_guests(int) from public, anon, authenticated;

-- Roz raat 03:17 UTC par chalega. pg_cron pehle enable hona chahiye
-- (Dashboard -> Database -> Extensions -> pg_cron). Na ho to sirf notice aayega.
do $$ begin
  create extension if not exists pg_cron;
  perform cron.unschedule('cleanup-old-guests') where exists (select 1 from cron.job where jobname = 'cleanup-old-guests');
  perform cron.schedule('cleanup-old-guests', '17 3 * * *', 'select public.cleanup_old_guests(30)');
exception when others then
  raise notice 'pg_cron schedule nahi hua (%). Extensions mein pg_cron enable karke ye block dobara run karein.', sqlerrm;
end $$;



-- ################ 04_dm.sql ################
-- Private messages (DM). Run once in Supabase > SQL Editor.

create table if not exists public.stranger_dms (
  id           bigserial primary key,
  sender_id    uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  content      text not null check (char_length(content) between 1 and 500),
  created_at   timestamptz not null default now(),
  read_at      timestamptz,
  check (sender_id <> recipient_id)
);
create index if not exists stranger_dms_recipient_idx on public.stranger_dms (recipient_id, created_at desc);
create index if not exists stranger_dms_pair_idx on public.stranger_dms (sender_id, recipient_id, id desc);

create table if not exists public.stranger_dm_blocks (
  blocker_id uuid not null references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id)
);

alter table public.stranger_dms enable row level security;
alter table public.stranger_dm_blocks enable row level security;

-- helper: has b blocked a? (security definer so the sender can't read block rows directly)
create or replace function public.dm_is_blocked(p_sender uuid, p_recipient uuid) returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from stranger_dm_blocks where blocker_id = p_recipient and blocked_id = p_sender);
$$;

-- rate limit: max 20 DMs per minute per sender
create or replace function public.dm_rate_limit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from stranger_dms where sender_id = new.sender_id and created_at > now() - interval '1 minute') >= 20 then
    raise exception 'dm_rate_limited';
  end if;
  return new;
end $$;
drop trigger if exists dm_rate_trg on public.stranger_dms;
create trigger dm_rate_trg before insert on public.stranger_dms for each row execute function public.dm_rate_limit();

drop policy if exists dm_read on public.stranger_dms;
create policy dm_read on public.stranger_dms for select to authenticated
  using (sender_id = auth.uid() or recipient_id = auth.uid());

drop policy if exists dm_insert on public.stranger_dms;
create policy dm_insert on public.stranger_dms for insert to authenticated
  with check (
    sender_id = auth.uid()
    and not public.dm_is_blocked(sender_id, recipient_id)
    and not exists (select 1 from stranger_users where id = auth.uid() and banned)
    and exists (select 1 from stranger_users where id = recipient_id)
  );

-- recipient may only set read_at (never edit content)
drop policy if exists dm_update on public.stranger_dms;
create policy dm_update on public.stranger_dms for update to authenticated
  using (recipient_id = auth.uid()) with check (recipient_id = auth.uid());
revoke update on public.stranger_dms from authenticated;
grant update (read_at) on public.stranger_dms to authenticated;

drop policy if exists dmb_read on public.stranger_dm_blocks;
create policy dmb_read on public.stranger_dm_blocks for select to authenticated using (blocker_id = auth.uid());
drop policy if exists dmb_insert on public.stranger_dm_blocks;
create policy dmb_insert on public.stranger_dm_blocks for insert to authenticated with check (blocker_id = auth.uid());
drop policy if exists dmb_delete on public.stranger_dm_blocks;
create policy dmb_delete on public.stranger_dm_blocks for delete to authenticated using (blocker_id = auth.uid());

do $$ begin alter publication supabase_realtime add table public.stranger_dms;
exception when duplicate_object then null; end $$;



-- ################ 05_word_filter.sql ################
-- =====================================================================
-- WORD FILTER: room aur DM dono messages par. Restricted word wala message reject.
-- Dobara run karne par bhi safe hai.
-- Word sirf ek token hona chahiye (multi-word phrase abhi match nahi hota).
-- =====================================================================
create table if not exists public.stranger_banned_words (
  word text primary key
    check (word = lower(word) and char_length(word) between 2 and 40 and word ~ '^[[:alnum:]_]+$')
);
alter table public.stranger_banned_words enable row level security;
revoke all on public.stranger_banned_words from anon, authenticated;
-- koi policy nahi: browser se koi nahi padh/likh sakta. Words SQL editor se add/remove karein.

create or replace function public.word_filter() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (
    select 1 from public.stranger_banned_words w
    where w.word = any (regexp_split_to_array(lower(new.content), '[^[:alnum:]_]+'))
  ) then
    raise exception 'word_filtered';
  end if;
  return new;
end $$;

drop trigger if exists trg_word_filter on public.stranger_room_msgs;
create trigger trg_word_filter before insert on public.stranger_room_msgs
  for each row execute function public.word_filter();

drop trigger if exists trg_word_filter on public.stranger_dms;
create trigger trg_word_filter before insert on public.stranger_dms
  for each row execute function public.word_filter();

-- Words add karne ka example (SQL Editor mein):
-- insert into public.stranger_banned_words (word) values ('exampleword') on conflict do nothing;



-- ################ 06_chat_phase1.sql ################
-- =====================================================================
-- PHASE 1: Telegram-style private chats
-- Order: 04_dm.sql -> 05_word_filter.sql -> 06_chat_phase1.sql (sab SQL Editor mein, ek ek karke)
-- Dobara run karne par bhi safe hai.
-- =====================================================================

-- ---------- 1) columns ----------
alter table public.stranger_dms
  add column if not exists edited_at timestamptz,
  add column if not exists deleted_all boolean not null default false,
  add column if not exists hidden_for uuid[] not null default '{}';

alter table public.stranger_users add column if not exists last_seen_at timestamptz;

-- ---------- 2) threads: har 1-on-1 chat ka status (request / accepted / declined) ----------
create table if not exists public.stranger_dm_threads (
  user_a       uuid not null references auth.users(id) on delete cascade,
  user_b       uuid not null references auth.users(id) on delete cascade,
  status       text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  requester_id uuid not null references auth.users(id) on delete cascade,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (user_a, user_b),
  check (user_a < user_b),
  check (requester_id in (user_a, user_b))
);
alter table public.stranger_dm_threads enable row level security;
drop policy if exists thr_read on public.stranger_dm_threads;
create policy thr_read on public.stranger_dm_threads for select to authenticated
  using (auth.uid() in (user_a, user_b));
revoke all on public.stranger_dm_threads from anon, authenticated;
grant select on public.stranger_dm_threads to authenticated;

-- migration: purani DM conversations threads ban jayein (accepted), taaki purane chats na khoven
insert into public.stranger_dm_threads (user_a, user_b, status, requester_id, created_at, updated_at)
select least(sender_id, recipient_id), greatest(sender_id, recipient_id), 'accepted',
       (array_agg(sender_id order by id))[1], min(created_at), max(created_at)
from public.stranger_dms
group by least(sender_id, recipient_id), greatest(sender_id, recipient_id)
on conflict do nothing;

-- ---------- 3) messages: direct insert/update band, sab functions se ----------
revoke insert, update, delete on public.stranger_dms from authenticated;
grant select on public.stranger_dms to authenticated;

-- edit par bhi word filter
drop trigger if exists trg_word_filter_upd on public.stranger_dms;
create trigger trg_word_filter_upd before update of content on public.stranger_dms
  for each row execute function public.word_filter();

-- ---------- 4) send (request logic yahan) ----------
create or replace function public.dm_send(p_to uuid, p_text text) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := auth.uid();
  v_a uuid; v_b uuid;
  v_t public.stranger_dm_threads%rowtype;
  v_cnt int; v_id bigint;
  v_txt text := btrim(coalesce(p_text, ''));
begin
  if v_me is null then raise exception 'not_logged_in'; end if;
  if p_to = v_me then raise exception 'invalid_recipient'; end if;
  if not exists (select 1 from public.stranger_users where id = p_to and not banned) then
    raise exception 'invalid_recipient';
  end if;
  if exists (select 1 from public.stranger_users where id = v_me and banned) then raise exception 'restricted'; end if;
  if char_length(v_txt) < 1 or char_length(v_txt) > 500 then raise exception 'invalid_length'; end if;
  if public.dm_is_blocked(v_me, p_to) or public.dm_is_blocked(p_to, v_me) then raise exception 'blocked'; end if;

  v_a := least(v_me, p_to); v_b := greatest(v_me, p_to);
  select * into v_t from public.stranger_dm_threads where user_a = v_a and user_b = v_b;
  if not found then
    insert into public.stranger_dm_threads (user_a, user_b, status, requester_id)
      values (v_a, v_b, 'pending', v_me);
  elsif v_t.status = 'declined' then
    raise exception 'declined';
  elsif v_t.status = 'pending' then
    if v_t.requester_id <> v_me then raise exception 'accept_first'; end if;
    select count(*) into v_cnt from public.stranger_dms
      where sender_id = v_me and recipient_id = p_to;
    if v_cnt >= 3 then raise exception 'request_limit'; end if;
  end if;

  insert into public.stranger_dms (sender_id, recipient_id, content)
    values (v_me, p_to, v_txt) returning id into v_id;
  update public.stranger_dm_threads set updated_at = now() where user_a = v_a and user_b = v_b;
  return v_id;
end $$;

-- ---------- 5) accept / decline a request (sirf receiver) ----------
create or replace function public.dm_respond(p_partner uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_me uuid := auth.uid(); v_a uuid; v_b uuid; v_t public.stranger_dm_threads%rowtype;
begin
  if v_me is null then raise exception 'not_logged_in'; end if;
  v_a := least(v_me, p_partner); v_b := greatest(v_me, p_partner);
  select * into v_t from public.stranger_dm_threads where user_a = v_a and user_b = v_b;
  if not found or v_t.status <> 'pending' then raise exception 'not_pending'; end if;
  if v_t.requester_id = v_me then raise exception 'not_allowed'; end if;
  update public.stranger_dm_threads
     set status = case when p_accept then 'accepted' else 'declined' end, updated_at = now()
   where user_a = v_a and user_b = v_b;
end $$;

-- ---------- 6) edit (sirf sender, 15 minute ke andar, deleted nahi) ----------
create or replace function public.dm_edit(p_id bigint, p_text text) returns void
language plpgsql security definer set search_path = public as $$
declare v_me uuid := auth.uid(); m public.stranger_dms%rowtype; v_txt text := btrim(coalesce(p_text, ''));
begin
  if v_me is null then raise exception 'not_logged_in'; end if;
  select * into m from public.stranger_dms where id = p_id;
  if not found or m.sender_id <> v_me or m.deleted_all then raise exception 'not_allowed'; end if;
  if now() - m.created_at > interval '15 minutes' then raise exception 'edit_expired'; end if;
  if char_length(v_txt) < 1 or char_length(v_txt) > 500 then raise exception 'invalid_length'; end if;
  update public.stranger_dms set content = v_txt, edited_at = now() where id = p_id;
end $$;

-- ---------- 7) delete: 'me' = sirf mere liye, 'all' = sabke liye (sender, 48 ghante ke andar) ----------
create or replace function public.dm_delete(p_id bigint, p_mode text) returns void
language plpgsql security definer set search_path = public as $$
declare v_me uuid := auth.uid(); m public.stranger_dms%rowtype;
begin
  if v_me is null then raise exception 'not_logged_in'; end if;
  select * into m from public.stranger_dms where id = p_id;
  if not found or v_me not in (m.sender_id, m.recipient_id) then raise exception 'not_allowed'; end if;

  if p_mode = 'me' then
    update public.stranger_dms set hidden_for = array_append(hidden_for, v_me)
      where id = p_id and not (v_me = any(hidden_for));
  elsif p_mode = 'all' then
    if m.sender_id <> v_me then raise exception 'not_allowed'; end if;
    if now() - m.created_at > interval '48 hours' then raise exception 'delete_expired'; end if;
    update public.stranger_dms set deleted_all = true, content = '(deleted)' where id = p_id;
  else
    raise exception 'not_allowed';
  end if;
end $$;

-- ---------- 8) read ticks: receiver ke saare unread msgs padh liye ----------
create or replace function public.dm_mark_read(p_partner uuid) returns void
language sql security definer set search_path = public as $$
  update public.stranger_dms set read_at = now()
   where recipient_id = auth.uid() and sender_id = p_partner and read_at is null;
$$;

-- ---------- 9) chat list (last message, unread, status) ----------
create or replace function public.dm_list()
returns table (
  partner_id uuid, username text, country_code text, show_flag boolean, last_seen_at timestamptz,
  status text, requester_id uuid, last_id bigint, last_content text, last_sender_id uuid,
  last_at timestamptz, last_deleted boolean, unread int
)
language sql security definer stable set search_path = public as $$
with th as (
  select case when t.user_a = auth.uid() then t.user_b else t.user_a end as pid,
         t.status as st, t.requester_id as rq, t.updated_at as upd
  from public.stranger_dm_threads t
  where auth.uid() in (t.user_a, t.user_b) and t.status <> 'declined'
),
lastm as (
  select distinct on (th.pid) th.pid as pid, m.id as mid, m.content as mcontent,
         m.sender_id as msender, m.created_at as mat, m.deleted_all as mdel
  from th
  join public.stranger_dms m
    on (m.sender_id = auth.uid() and m.recipient_id = th.pid)
    or (m.sender_id = th.pid and m.recipient_id = auth.uid())
  where not (auth.uid() = any(m.hidden_for))
  order by th.pid, m.id desc
),
unr as (
  select m.sender_id as pid, count(*)::int as n
  from public.stranger_dms m
  where m.recipient_id = auth.uid() and m.read_at is null and not (auth.uid() = any(m.hidden_for))
  group by m.sender_id
)
select th.pid, u.username, u.country_code, u.show_flag, u.last_seen_at,
       th.st, th.rq, lm.mid, lm.mcontent, lm.msender, lm.mat, lm.mdel, coalesce(unr.n, 0)
from th
join public.stranger_users u on u.id = th.pid
left join lastm lm on lm.pid = th.pid
left join unr on unr.pid = th.pid
order by coalesce(lm.mat, th.upd) desc;
$$;

-- ---------- 10) username se user dhoondho (exact match) ----------
create or replace function public.find_user_by_name(p_name text)
returns table (id uuid, username text, country_code text, show_flag boolean, last_seen_at timestamptz)
language sql security definer stable set search_path = public as $$
  select u.id, u.username, u.country_code, u.show_flag, u.last_seen_at
  from public.stranger_users u
  where auth.uid() is not null and u.username = lower(btrim(p_name))
    and u.id <> auth.uid() and not u.banned;
$$;

-- ---------- 11) last seen: app khuli ho to har minute update ----------
create or replace function public.touch_last_seen() returns void
language sql security definer set search_path = public as $$
  update public.stranger_users set last_seen_at = now() where id = auth.uid();
$$;

-- ---------- 12) permissions ----------
revoke execute on function public.dm_send(uuid, text), public.dm_respond(uuid, boolean),
  public.dm_edit(bigint, text), public.dm_delete(bigint, text), public.dm_mark_read(uuid),
  public.dm_list(), public.find_user_by_name(text), public.touch_last_seen() from public, anon;
grant execute on function public.dm_send(uuid, text), public.dm_respond(uuid, boolean),
  public.dm_edit(bigint, text), public.dm_delete(bigint, text), public.dm_mark_read(uuid),
  public.dm_list(), public.find_user_by_name(text), public.touch_last_seen() to authenticated;

-- ---------- 13) realtime: threads ke changes bhi live ----------
do $$ begin alter publication supabase_realtime add table public.stranger_dm_threads;
exception when duplicate_object then null; end $$;



-- ################ 07_bugs.sql ################
-- Bug reports + Bug Resolver. Run once in Supabase > SQL Editor (needs public.is_admin() from 03_features.sql).

create table if not exists public.stranger_bugs (
  id          bigserial primary key,
  user_id     uuid not null references public.stranger_users(id) on delete cascade,
  title       text not null check (char_length(title) between 5 and 100),
  description text not null check (char_length(description) between 10 and 2000),
  status      text not null default 'open' check (status in ('open','accepted','in_progress','resolved','rejected')),
  admin_note  text check (char_length(admin_note) <= 500),
  created_at  timestamptz not null default now(),
  resolved_at timestamptz
);
create table if not exists public.stranger_bug_files (
  id      bigserial primary key,
  bug_id  bigint not null references public.stranger_bugs(id) on delete cascade,
  path    text not null unique,
  name    text not null,
  kind    text not null check (kind in ('image','video'))
);
create index if not exists stranger_bugs_status_idx on public.stranger_bugs (status, created_at desc);

alter table public.stranger_bugs enable row level security;
alter table public.stranger_bug_files enable row level security;

-- Everyone logged in sees resolved bugs (Bug Resolver page); owners see their own; admins see all.
drop policy if exists bug_read on public.stranger_bugs;
create policy bug_read on public.stranger_bugs for select to authenticated
  using (user_id = auth.uid() or status = 'resolved' or public.is_admin());
drop policy if exists bug_insert on public.stranger_bugs;
create policy bug_insert on public.stranger_bugs for insert to authenticated
  with check (user_id = auth.uid() and status = 'open'
              and not exists (select 1 from public.stranger_users where id = auth.uid() and banned));

drop policy if exists bugf_read on public.stranger_bug_files;
create policy bugf_read on public.stranger_bug_files for select to authenticated
  using (exists (select 1 from public.stranger_bugs b where b.id = bug_id));  -- inherits bug visibility
drop policy if exists bugf_insert on public.stranger_bug_files;
create policy bugf_insert on public.stranger_bug_files for insert to authenticated
  with check (exists (select 1 from public.stranger_bugs b where b.id = bug_id and b.user_id = auth.uid())
              and (select count(*) from public.stranger_bug_files f where f.bug_id = stranger_bug_files.bug_id) < 3);

-- max 5 bug reports per hour per user
create or replace function public.bug_rate_limit() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from stranger_bugs where user_id = new.user_id and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'bug_rate_limited';
  end if;
  return new;
end $$;
drop trigger if exists bug_rate_trg on public.stranger_bugs;
create trigger bug_rate_trg before insert on public.stranger_bugs for each row execute function public.bug_rate_limit();

-- Admin: list all bugs with reporter name
create or replace function public.admin_bugs(p_status text default null)
returns table (id bigint, user_id uuid, username text, title text, description text, status text,
               admin_note text, created_at timestamptz, resolved_at timestamptz)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  return query select b.id, b.user_id, u.username, b.title, b.description, b.status, b.admin_note, b.created_at, b.resolved_at
    from stranger_bugs b join stranger_users u on u.id = b.user_id
    where p_status is null or p_status = '' or b.status = p_status
    order by b.created_at desc limit 200;
end $$;

-- Admin: accept / start / resolve / reject
create or replace function public.admin_set_bug(p_bug bigint, p_status text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  if p_status not in ('open','accepted','in_progress','resolved','rejected') then raise exception 'bad_status'; end if;
  update stranger_bugs set status = p_status, admin_note = nullif(left(p_note, 500), ''),
         resolved_at = case when p_status = 'resolved' then now() else null end
   where id = p_bug;
end $$;

-- Public list for Bug Resolver page (reporter names included)
create or replace function public.resolved_bugs()
returns table (id bigint, username text, title text, admin_note text, resolved_at timestamptz)
language sql security definer set search_path = public as $$
  select b.id, u.username, b.title, b.admin_note, b.resolved_at
  from stranger_bugs b join stranger_users u on u.id = b.user_id
  where b.status = 'resolved' order by b.resolved_at desc limit 100;
$$;

-- Storage bucket for screenshots / screen recordings (private, 25 MB per file)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bug-files', 'bug-files', false, 26214400, array['image/png','image/jpeg','image/webp','image/gif','video/mp4','video/webm','video/quicktime'])
on conflict (id) do update set file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists bugs_up on storage.objects;
create policy bugs_up on storage.objects for insert to authenticated
  with check (bucket_id = 'bug-files' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists bugs_dl on storage.objects;
create policy bugs_dl on storage.objects for select to authenticated
  using (bucket_id = 'bug-files' and (
    (storage.foldername(name))[1] = auth.uid()::text or public.is_admin()
    or exists (select 1 from public.stranger_bug_files f where f.path = name)));  -- inherits bug visibility

grant execute on function public.admin_bugs(text), public.admin_set_bug(bigint, text, text), public.resolved_bugs() to authenticated;



-- ################ 08_clear_and_bot.sql ################
-- =====================================================================
-- 08: Room chat har 25 minute mein clear + history (archive) + moderator bot
-- Private DM ko ye kabhi nahi chhuta. Dobara run karne par bhi safe hai.
--
-- Chalane se pehle (ek baar):
--   1) Dashboard -> Database -> Extensions: pg_cron ON karein.
--   2) Dashboard -> Authentication -> Users -> "Add user": email modbot@bot.local,
--      koi bhi random password, Auto Confirm ON. Us user ka UUID copy karein.
--   3) Neeche setup_bot('UUID-YAHAN') chalayein (ek baar).
--   4) Edge function deploy + webhook: README dekhein.
-- =====================================================================

-- ---------- 1) columns / tables ----------
alter table public.stranger_users add column if not exists is_bot boolean not null default false;

create table if not exists public.stranger_room_archive (
  id            bigserial primary key,
  original_id   bigint not null,
  room_id       int not null references public.stranger_rooms(id),
  sender_id     uuid,
  username      text,
  is_bot        boolean not null default false,
  content       text not null,
  hidden        boolean not null default false,
  created_at    timestamptz not null,
  archived_at   timestamptz not null default now(),
  clear_run_id  bigint
);
create index if not exists stranger_room_archive_room_idx on public.stranger_room_archive (room_id, id desc);

create table if not exists public.stranger_clear_runs (
  id           bigserial primary key,
  room_id      int not null references public.stranger_rooms(id),
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  cleared_count int not null default 0
);

create table if not exists public.stranger_clear_state (
  id       int primary key default 1 check (id = 1),
  last_run timestamptz not null default '2000-01-01'
);
insert into public.stranger_clear_state (id) values (1) on conflict do nothing;

-- report ko archived message se jodo, taaki clear ke baad bhi evidence dikhe
alter table public.stranger_room_reports
  add column if not exists archive_id bigint references public.stranger_room_archive(id) on delete set null;

alter table public.stranger_room_archive enable row level security;
alter table public.stranger_clear_runs enable row level security;
alter table public.stranger_clear_state enable row level security;
revoke all on public.stranger_room_archive, public.stranger_clear_runs, public.stranger_clear_state
  from anon, authenticated;
-- koi policy nahi: sirf security definer functions (admin RPCs) se padha jaata hai

-- ---------- 2) bot setup (ek baar) ----------
create or replace function public.setup_bot(p_user uuid, p_username text default 'modbot')
returns void language sql security definer set search_path = public as $$
  insert into public.stranger_users (id, username, age_confirmed, is_bot, interests)
  values (p_user, lower(p_username), true, true, '{}')
  on conflict (id) do update set is_bot = true, username = excluded.username, banned = false;
$$;
revoke execute on function public.setup_bot(uuid, text) from public, anon, authenticated;

create or replace function public.bot_user_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.stranger_users where is_bot limit 1;
$$;

-- client ke liye: bot ka naam (active panel mein dikhane ke liye)
create or replace function public.get_bot_info()
returns table (user_id uuid, username text)
language sql stable security definer set search_path = public as $$
  select id, username from public.stranger_users where is_bot and auth.uid() is not null limit 1;
$$;

-- ---------- 3) clear: archive, phir delete, phir bot ka notice ----------
create or replace function public.clear_room_chats() returns int
language plpgsql security definer set search_path = public as $$
declare
  r record; n int; run bigint; total int := 0;
  bot uuid := public.bot_user_id();
begin
  for r in select id from public.stranger_rooms order by id loop
    -- sirf wahi room clear hoga jahan user ke messages hon (bot-only / khali room nahi)
    select count(*) into n
      from public.stranger_room_msgs m join public.stranger_users u on u.id = m.sender_id
      where m.room_id = r.id and not u.is_bot;
    continue when n = 0;

    insert into public.stranger_clear_runs (room_id) values (r.id) returning id into run;

    insert into public.stranger_room_archive
      (original_id, room_id, sender_id, username, is_bot, content, hidden, created_at, clear_run_id)
    select m.id, m.room_id, m.sender_id, u.username, u.is_bot, m.content, m.hidden, m.created_at, run
    from public.stranger_room_msgs m left join public.stranger_users u on u.id = m.sender_id
    where m.room_id = r.id
    order by m.id;

    -- report ko archive row se jodo (delete se pehle)
    update public.stranger_room_reports rr
       set archive_id = a.id
      from public.stranger_room_archive a
     where a.clear_run_id = run and a.original_id = rr.message_id;

    delete from public.stranger_room_msgs where room_id = r.id;

    if bot is not null then
      insert into public.stranger_room_msgs (room_id, sender_id, content)
      values (r.id, bot, 'Room chat clear ho gaya (har 25 min). Purani history admin ke paas hai.');
    end if;

    update public.stranger_clear_runs set finished_at = now(), cleared_count = n where id = run;
    total := total + n;
  end loop;

  update public.stranger_clear_state set last_run = now() where id = 1;
  return total;
end $$;

-- cron har minute chalta hai, lekin clear sirf tab jab last clear ko 25 minute ho gaye
create or replace function public.maybe_clear_room_chats() returns int
language plpgsql security definer set search_path = public as $$
begin
  if (select last_run from public.stranger_clear_state where id = 1) > now() - interval '25 minutes' then
    return 0;
  end if;
  return public.clear_room_chats();
end $$;

do $$ begin
  create extension if not exists pg_cron;
  perform cron.schedule('room-clear-25min', '* * * * *', 'select public.maybe_clear_room_chats()');
exception when others then
  raise notice 'pg_cron nahi chal raha: Dashboard -> Database -> Extensions se enable karein, phir ye file dobara chalayein.';
end $$;

-- ---------- 4) admin history (sirf admin) ----------
create or replace function public.admin_room_history(
  p_room int default null, p_query text default '', p_limit int default 200)
returns table (archive_id bigint, room_id int, room_name text, username text, is_bot boolean,
               content text, hidden boolean, created_at timestamptz, archived_at timestamptz,
               clear_run_id bigint, report_count int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  return query
    select a.id, a.room_id, rm.name, a.username, a.is_bot, a.content, a.hidden,
           a.created_at, a.archived_at, a.clear_run_id,
           (select count(*)::int from public.stranger_room_reports rr where rr.archive_id = a.id)
    from public.stranger_room_archive a
    join public.stranger_rooms rm on rm.id = a.room_id
    where (p_room is null or a.room_id = p_room)
      and (coalesce(p_query, '') = '' or a.username ilike '%' || p_query || '%' or a.content ilike '%' || p_query || '%')
    order by a.id desc
    limit least(greatest(p_limit, 1), 500);
end $$;

create or replace function public.admin_clear_runs(p_limit int default 100)
returns table (run_id bigint, room_name text, started_at timestamptz, finished_at timestamptz, cleared_count int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  return query
    select c.id, rm.name, c.started_at, c.finished_at, c.cleared_count
    from public.stranger_clear_runs c join public.stranger_rooms rm on rm.id = c.room_id
    order by c.id desc limit least(greatest(p_limit, 1), 500);
end $$;

revoke execute on function public.bot_user_id(), public.clear_room_chats(), public.maybe_clear_room_chats(),
  public.admin_room_history(int, text, int), public.admin_clear_runs(int) from public, anon;
grant execute on function public.get_bot_info() to authenticated;
grant execute on function public.admin_room_history(int, text, int), public.admin_clear_runs(int) to authenticated;


-- ################ bot + admin ################
-- Pehle Authentication > Users mein modbot@bot.local banayein.
select public.setup_bot(id, 'nova_modbot') from auth.users where email = 'modbot@bot.local';
-- App mein account banane ke baad ye chalayein:
insert into public.stranger_admins (user_id)
select id from public.stranger_users where username = 'krishna4115'
on conflict (user_id) do nothing;
