-- 09 ke BAAD run karein
create or replace function public.mod_restricted() returns table (user_id uuid, username text, banned boolean, until timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_staff() then raise exception 'not_admin'; end if;
  return query select u.id, u.username::text, u.banned, case when u.banned then u.banned_until else u.muted_until end
    from stranger_users u where u.banned or u.muted_until > now() order by 2 limit 100;
end $$;

-- ek user ke pichhle 24 ghante ke room messages ek saath delete
create or replace function public.mod_purge(p_user uuid) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_staff() then raise exception 'not_admin'; end if;
  if exists (select 1 from stranger_admins where user_id = p_user)
     or (not public.is_admin() and exists (select 1 from stranger_mods where user_id = p_user)) then
    raise exception 'protected_user'; end if;
  update stranger_room_msgs set reply_snippet = null where reply_to in
    (select id from stranger_room_msgs where sender_id = p_user and created_at > now() - interval '24 hours');
  delete from stranger_room_msgs where sender_id = p_user and created_at > now() - interval '24 hours';
  get diagnostics n = row_count;
  insert into stranger_mod_log (admin_id, action, target_user, note) values (auth.uid(), 'purge', p_user, n || ' messages');
  return n;
end $$;
revoke execute on function public.mod_restricted(), public.mod_purge(uuid) from public, anon;
grant execute on function public.mod_restricted(), public.mod_purge(uuid) to authenticated;
