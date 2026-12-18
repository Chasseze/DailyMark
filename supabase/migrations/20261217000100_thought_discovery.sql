-- The only rows visible to readers are published Thoughts. The queue also
-- retains a record of published ideas, even if a catalog item is withdrawn.
begin;
alter table public.thoughts
  add column source_title text,
  add column source_published_at timestamptz,
  add column featured_week date unique;

create table private.thought_queue (
  source_url text primary key check (length(source_url) <= 1000 and source_url ~ '^https://[^/[:space:]]+/'),
  source_title text not null check(length(source_title) between 5 and 300),
  source_name text not null check(length(source_name) between 2 and 100),
  author text not null check(length(author) <= 150),
  source_date timestamptz not null,
  title text not null check(length(title) between 5 and 120),
  content text not null check(length(content) between 220 and 2400),
  collection text not null check(length(collection) between 2 and 48),
  tags text[] not null check(cardinality(tags) between 1 and 4),
  idea text not null check(length(idea) between 10 and 140),
  quality smallint not null check(quality between 4 and 5),
  queued_at timestamptz not null default now(),
  released_at timestamptz
);
create unique index thought_queue_idea on private.thought_queue(lower(idea));
create unique index thought_queue_title on private.thought_queue(lower(title));
create unique index thought_queue_source on private.thought_queue(lower(source_title));
revoke all on private.thought_queue from public, anon, authenticated;

-- The editorial worker only needs public titles, short topic descriptions
-- and which submitted links are new. Never read profiles, notes or bookmarks.
create function public.thought_discovery_state(urls text[]) returns jsonb
language sql security definer set search_path = '' as $$
  select jsonb_build_object(
    'seen', array(select u from unnest(urls) u where
      exists(select from private.thought_queue q where q.source_url=u) or
      exists(select from public.thoughts t where t.source_url=u)),
    'pending', (select count(*) from private.thought_queue
      where released_at is null and source_date > now()-interval '30 days'),
    'history', array(select description from (
      select idea as description, queued_at as ts from private.thought_queue
      union all
      select title, published_at from public.thoughts where source_title is null
    ) topics order by ts desc limit 80)
  )
$$;

create function public.queue_thoughts(items jsonb) returns integer
language plpgsql security definer set search_path = '' as $$
declare inserted integer;
begin
  if jsonb_array_length(items)>5 then raise exception 'Batch too large'; end if;
  insert into private.thought_queue
    (source_url,source_title,source_name,author,source_date,title,content,collection,tags,idea,quality)
  select source_url,source_title,source_name,author,source_date,title,content,collection,tags,idea,quality
  from jsonb_to_recordset(items) as x(source_url text,source_title text,source_name text,
    author text,source_date timestamptz,title text,content text,collection text,
    tags text[],idea text,quality smallint)
  where source_date between now()-interval '30 days' and now()
    and not exists (select from public.thoughts t
      where t.source_url=x.source_url or lower(t.title)=lower(x.title))
  on conflict do nothing;
  get diagnostics inserted = row_count;
  return inserted;
end $$;

revoke all on function public.thought_discovery_state(text[]), public.queue_thoughts(jsonb)
  from public, anon, authenticated;
grant execute on function public.thought_discovery_state(text[]), public.queue_thoughts(jsonb)
  to service_role;

-- Preserve the existing 06:00 UTC cron and Visuals semantics. No force flag
-- can mint more than five new Thoughts per UTC date or refresh an old row.
create or replace function public.promote_daily_drops(p_count int default 3, p_force boolean default false)
returns table (feed_kind text, drops_promoted int)
language plpgsql security definer set search_path = '' as $$
declare
  today date := (now() at time zone 'UTC')::date;
  week_start date := date_trunc('week', now() at time zone 'UTC')::date;
  remaining int;
  promoted_count int;
  pick_week boolean;
begin
  if p_count is null or p_count < 1 then raise exception 'Invalid count'; end if;
  perform pg_advisory_xact_lock(hashtext('dailymark:daily-drops'));
  select 5-count(*) into remaining from private.thought_queue
    where released_at >= today::timestamp at time zone 'UTC';
  select not exists(select from public.thoughts where featured_week=week_start) into pick_week;

  with ranked as (
    select source_url, quality, source_date,
      row_number() over(partition by source_name order by quality desc,source_date desc,source_url) as slot
    from private.thought_queue
    where released_at is null and source_date > now()-interval '30 days'
  ), chosen as (
    select source_url, row_number() over(order by slot,quality desc,source_date desc,source_url) as position
    from ranked order by position limit greatest(0,remaining)
  ), ready as (
    update private.thought_queue q set released_at=now()
    from chosen c where q.source_url=c.source_url returning q.*, c.position
  )
  insert into public.thoughts(title,content,author,source_name,source_url,tags,collection,
                              published_at,source_title,source_published_at,featured_week)
  select title,content,author,source_name,source_url,tags,collection,now(),source_title,
         source_date,case when pick_week and position=1 then week_start end
  from ready;
  get diagnostics promoted_count = row_count;
  insert into public.daily_drop_runs(run_date,kind,promoted) values(today,'thoughts',promoted_count)
    on conflict(run_date,kind) do update set
      promoted=public.daily_drop_runs.promoted+excluded.promoted,ran_at=now();
  return query select 'thoughts'::text,promoted_count;

  promoted_count := 0;
  if p_force or not exists(select from public.daily_drop_runs where run_date=today and kind='visuals') then
    update public.visuals set published_at=now() where id in (
      select id from public.visuals where published_at<=now()-interval '2 days'
      order by published_at,id limit p_count);
    get diagnostics promoted_count = row_count;
    insert into public.daily_drop_runs(run_date,kind,promoted) values(today,'visuals',promoted_count)
      on conflict(run_date,kind) do update set
        promoted=public.daily_drop_runs.promoted+excluded.promoted,ran_at=now();
  end if;
  return query select 'visuals'::text,promoted_count;
end $$;
notify pgrst, 'reload schema';
commit;
