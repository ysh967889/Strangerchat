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
