-- 08 ke BAAD run karein; dobara run karna safe hai
alter table public.stranger_users add column if not exists muted_until timestamptz,
  add column if not exists banned_until timestamptz, add column if not exists last_room_msg timestamptz;
alter table public.stranger_mod_log add column if not exists note text;

create table if not exists public.stranger_settings (
  id int primary key default 1 check (id = 1),
  slow_seconds int not null default 0 check (slow_seconds between 0 and 300),
  notice text not null default '');
insert into public.stranger_settings (id) values (1) on conflict do nothing;
alter table public.stranger_settings enable row level security;
revoke all on public.stranger_settings from anon, authenticated;
grant select on public.stranger_settings to authenticated;
drop policy if exists ss_read on public.stranger_settings;
create policy ss_read on public.stranger_settings for select to authenticated using (true);

create or replace function public.mod_punish(p_user uuid, p_type text, p_hours int, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare t timestamptz := now() + make_interval(hours => nullif(p_hours, 0));
begin
  if not public.is_staff() then raise exception 'not_admin'; end if;
  if p_user = auth.uid() or exists (select 1 from stranger_admins where user_id = p_user)
     or (not public.is_admin() and exists (select 1 from stranger_mods where user_id = p_user)) then
    raise exception 'protected_user'; end if;
  if p_type <> 'unmute' and coalesce(trim(p_reason), '') = '' then raise exception 'reason_required'; end if;
  if p_type = 'ban' then
    perform public.admin_set_ban(p_user, true);
    update stranger_users set banned_until = t where id = p_user;
    update stranger_mod_log set note = coalesce(p_hours || 'h', 'permanent') || ': ' || left(p_reason, 200)
      where id = (select max(id) from stranger_mod_log where admin_id = auth.uid() and target_user = p_user);
  elsif p_type in ('mute', 'unmute') then
    if p_type = 'mute' and t is null then raise exception 'hours_required'; end if;
    update stranger_users set muted_until = case when p_type = 'mute' then t end where id = p_user;
    insert into stranger_mod_log (admin_id, action, target_user, note) values (auth.uid(), p_type, p_user,
      case when p_type = 'mute' then p_hours || 'h: ' || left(p_reason, 200) end);
  else raise exception 'bad_action'; end if;
end $$;

create or replace function public.lift_my_ban() returns text
language sql security definer set search_path = public as $$
  update stranger_users set banned = false, banned_until = null
  where id = auth.uid() and banned and banned_until <= now();
  select l.note from stranger_mod_log l join stranger_users u on u.id = l.target_user
  where u.id = auth.uid() and u.banned and l.action = 'ban' order by l.id desc limit 1
$$;

create or replace function public.clear_ban_info() returns trigger language plpgsql as $$
begin
  if not new.banned then new.banned_until := null; end if;
  return new;
end $$;
drop trigger if exists clear_ban_info on public.stranger_users;
create trigger clear_ban_info before update of banned on public.stranger_users for each row execute function public.clear_ban_info();

-- mute (room + DM) aur slow mode (sirf room) server par
create or replace function public.send_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare u stranger_users%rowtype; s int;
begin
  select * into u from stranger_users where id = auth.uid() for update;
  if u.muted_until > now() then raise exception 'muted'; end if;
  if tg_table_name = 'stranger_room_msgs' and not public.is_staff() then
    select slow_seconds into s from stranger_settings;
    if s > 0 and u.last_room_msg > now() - make_interval(secs => s) then raise exception 'slow_mode'; end if;
    update stranger_users set last_room_msg = now() where id = u.id;
  end if;
  return new;
end $$;
drop trigger if exists send_guard on public.stranger_room_msgs;
create trigger send_guard before insert on public.stranger_room_msgs for each row execute function public.send_guard();
drop trigger if exists send_guard on public.stranger_dms;
create trigger send_guard before insert on public.stranger_dms for each row execute function public.send_guard();

create or replace function public.set_controls(p_slow int, p_notice text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'not_admin'; end if;
  update stranger_settings set slow_seconds = p_slow,
    notice = case when public.is_admin() then left(coalesce(p_notice, ''), 300) else notice end where id = 1;
  insert into stranger_mod_log (admin_id, action, note) values (auth.uid(), 'settings', 'slow ' || p_slow || 's');
end $$;

create or replace function public.staff_roles() returns table (user_id uuid, role text)
language sql stable security definer set search_path = public as $$
  select user_id, 'Admin' from stranger_admins
  union all select user_id, 'Mod' from stranger_mods where user_id not in (select user_id from stranger_admins)
$$;

create or replace function public.mod_log_list() returns table (at timestamptz, actor text, action text, target text, note text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  return query select l.created_at, a.username::text, l.action::text, t.username::text, l.note
    from stranger_mod_log l left join stranger_users a on a.id = l.admin_id
    left join stranger_users t on t.id = l.target_user order by l.id desc limit 100;
end $$;

revoke execute on function public.mod_punish(uuid, text, int, text), public.lift_my_ban(), public.set_controls(int, text),
  public.staff_roles(), public.mod_log_list() from public, anon;
grant execute on function public.mod_punish(uuid, text, int, text), public.lift_my_ban(), public.set_controls(int, text),
  public.staff_roles(), public.mod_log_list() to authenticated;
