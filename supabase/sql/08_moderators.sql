-- MODERATORS (01-07 ke BAAD run karein; dobara run karna safe hai)
-- Sirf admin kisi ko moderator bana / hata sakta hai.
create table if not exists public.stranger_mods (
  user_id uuid primary key references auth.users(id) on delete cascade,
  added_by uuid,
  created_at timestamptz not null default now()
);
alter table public.stranger_mods enable row level security;
revoke all on public.stranger_mods from anon, authenticated;

-- staff = admin, ya aisa moderator jo banned nahi hai
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin() or exists (
    select 1 from public.stranger_mods m join public.stranger_users u on u.id = m.user_id
    where m.user_id = auth.uid() and not u.banned)
$$;

create or replace function public.admin_set_mod(p_user uuid, p_on boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  if p_on then
    insert into public.stranger_mods (user_id, added_by) values (p_user, auth.uid()) on conflict do nothing;
  else
    delete from public.stranger_mods where user_id = p_user;
  end if;
  insert into public.stranger_mod_log (admin_id, action, target_user)
  values (auth.uid(), case when p_on then 'add_mod' else 'remove_mod' end, p_user);
end $$;

create or replace function public.admin_mod_ids() returns setof uuid
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'not_admin'; end if;
  return query select user_id from public.stranger_mods;
end $$;

revoke execute on function public.is_staff(), public.admin_set_mod(uuid, boolean), public.admin_mod_ids() from public, anon;
grant execute on function public.is_staff(), public.admin_set_mod(uuid, boolean), public.admin_mod_ids() to authenticated;

-- Moderation ke 4 functions ab staff ke liye khulte hain (baaki sab admin-only hi rehta hai)
do $$
declare f regprocedure;
begin
  foreach f in array array[
    'public.admin_reports(text)', 'public.admin_review(bigint,uuid,text)',
    'public.admin_set_ban(uuid,boolean)', 'public.admin_users(text,boolean)']::regprocedure[]
  loop
    execute replace(pg_get_functiondef(f), 'public.is_admin()', 'public.is_staff()');
  end loop;
end $$;

-- Moderator par rok: admin/mod ko ban nahi, admin ke message ko haath nahi, apni reports khud band nahi
create or replace function public.mod_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.is_staff() and not public.is_admin() then
    if tg_table_name = 'stranger_users' then
      if new.banned is distinct from old.banned
         and exists (select 1 from public.stranger_mods where user_id = old.id) then
        raise exception 'cannot_ban_moderator';
      end if;
    elsif tg_table_name = 'stranger_room_reports' then
      if old.reported = auth.uid() and new.status is distinct from old.status then
        raise exception 'own_report';
      end if;
    elsif exists (select 1 from public.stranger_admins where user_id = old.sender_id) then
      if tg_op = 'DELETE' then raise exception 'admin_message'; end if;
      if new.hidden is distinct from old.hidden then raise exception 'admin_message'; end if;
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists mod_guard on public.stranger_users;
create trigger mod_guard before update on public.stranger_users for each row execute function public.mod_guard();
drop trigger if exists mod_guard on public.stranger_room_reports;
create trigger mod_guard before update on public.stranger_room_reports for each row execute function public.mod_guard();
drop trigger if exists mod_guard on public.stranger_room_msgs;
create trigger mod_guard before update or delete on public.stranger_room_msgs for each row execute function public.mod_guard();
