-- Rollback-only checks on the local stack.
begin;
do $$
declare
  batch jsonb;
  old_dates jsonb;
  n int;
begin
  if has_function_privilege('authenticated','public.queue_thoughts(jsonb)','execute')
    or has_function_privilege('anon','public.thought_discovery_state(text[])','execute')
    or has_function_privilege('authenticated','public.promote_daily_drops(int,boolean)','execute')
    or not has_function_privilege('service_role','public.queue_thoughts(jsonb)','execute')
  then raise exception 'Discovery permissions'; end if;
  select jsonb_object_agg(id, published_at) into old_dates from public.thoughts;
  select jsonb_agg(jsonb_build_object(
    'source_url','https://example.org/test/'||i,'source_name','Test '||(i%3),
    'source_date',now()-interval '2 days','source_title','Original piece '||i,
    'author','Test author','title','Example reflection '||i,'idea','Distinct example idea '||i,
    'tags',array['example'],'collection','Mind','quality',case when i=2 then 5 else 4 end,
    'content',repeat('A sentence about life. ',15))) into batch from generate_series(1,5) i;
  if public.queue_thoughts(batch) <> 5 then raise exception 'Enqueue failed'; end if;
  if public.queue_thoughts(batch) <> 0 then raise exception 'Duplicate batch'; end if;
  if public.queue_thoughts(jsonb_build_array(batch->0 || jsonb_build_object(
    'source_url','https://example.org/test/6','source_title','New source','title','Other title')))
    <> 0 then raise exception 'Repeated idea accepted'; end if;
  if public.queue_thoughts(jsonb_build_array(batch->0 || jsonb_build_object(
    'source_url','https://example.org/test/6','source_title','New source','title','Other title',
    'idea','A new train of thought'))) <> 1 then raise exception 'Sixth item rejected'; end if;
  if (public.thought_discovery_state(array['https://example.org/test/1'])->>'pending')::int <> 6
    then raise exception 'Unexpected queue'; end if;
  select drops_promoted into n from public.promote_daily_drops(3) where feed_kind='thoughts';
  if n<>5 then raise exception 'Unexpected publication count %',n; end if;
  select drops_promoted into n from public.promote_daily_drops(3,true) where feed_kind='thoughts';
  if n<>0 then raise exception 'Force bypassed daily limit'; end if;
  if (select count(*) from public.thoughts where featured_week is not null and source_title='Original piece 2')<>1
    then raise exception 'Weekly feature missing'; end if;
  if exists(select from public.thoughts where old_dates ? id::text and
    (old_dates->>id::text)::timestamptz <> published_at)
    then raise exception 'Old thought republished'; end if;
end $$;
rollback;
