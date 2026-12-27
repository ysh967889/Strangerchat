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
