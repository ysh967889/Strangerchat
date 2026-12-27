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
