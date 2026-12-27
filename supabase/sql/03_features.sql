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
