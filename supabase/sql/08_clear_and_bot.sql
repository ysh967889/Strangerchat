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
