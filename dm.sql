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
