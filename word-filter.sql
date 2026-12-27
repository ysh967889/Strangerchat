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
