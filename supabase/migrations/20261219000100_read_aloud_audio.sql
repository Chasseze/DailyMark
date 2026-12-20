-- Read aloud with Qwen voices.
--
-- Generated speech is kept in a private bucket, one folder per user, so a note
-- that hasn't changed replays from storage instead of calling Qwen again.
-- Only the read-aloud Edge Function (service role) writes here; users can read
-- and delete their own folder and nothing else.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('note-audio', 'note-audio', false, 20971520, array['audio/wav', 'audio/x-wav'])
on conflict (id) do nothing;

drop policy if exists "note audio: select" on storage.objects;
create policy "note audio: select" on storage.objects for select to authenticated
using (bucket_id = 'note-audio' and auth.uid()::text = (storage.foldername(name))[1]);

drop policy if exists "note audio: delete" on storage.objects;
create policy "note audio: delete" on storage.objects for delete to authenticated
using (bucket_id = 'note-audio' and auth.uid()::text = (storage.foldername(name))[1]);

-- A per-user daily allowance caps what a runaway client could spend.
create table if not exists public.read_aloud_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null default (now() at time zone 'utc')::date,
  characters integer not null default 0 check (characters >= 0),
  primary key (user_id, day)
);

alter table public.read_aloud_usage enable row level security;

drop policy if exists "read aloud usage: own rows" on public.read_aloud_usage;
create policy "read aloud usage: own rows" on public.read_aloud_usage
for select to authenticated using (user_id = auth.uid());

grant select on public.read_aloud_usage to authenticated;
grant all on public.read_aloud_usage to service_role;

-- Adds p_characters to today's total if it stays within p_daily_limit.
-- Returns false, and records nothing, when it would go over.
create or replace function public.read_aloud_reserve(
  p_user uuid,
  p_characters integer,
  p_daily_limit integer
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'utc')::date;
  v_total integer;
begin
  if p_characters <= 0 or p_characters > p_daily_limit then
    return false;
  end if;

  insert into public.read_aloud_usage (user_id, day, characters)
  values (p_user, v_today, p_characters)
  on conflict (user_id, day) do update
    set characters = read_aloud_usage.characters + excluded.characters
    where read_aloud_usage.characters + excluded.characters <= p_daily_limit
  returning characters into v_total;

  return v_total is not null;
end;
$$;

revoke all on function public.read_aloud_reserve(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.read_aloud_reserve(uuid, integer, integer) to service_role;
