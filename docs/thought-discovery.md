# DailyMark Thoughts discovery

## How publication works

[Discover Thoughts](../.github/workflows/discover.yml) reads the publisher feeds in
[scripts/discover.py](../scripts/discover.py) at 00:17, 06:17, 12:17 and 18:17 UTC.
GitHub can delay or skip scheduled runs and can disable schedules after prolonged
repository inactivity. The workflow runs on the default branch. A manual preview
does not connect to Supabase. A preview's generated text is visible in public
Actions logs, so use public sources only.

The worker interleaves RSS and Atom entries up to 21 days old. It uses the text a
publisher includes in the feed. It does not follow article links, bypass paywalls
or accept reader-submitted URLs. Before extending FEEDS check the publisher's
terms, attribution requirements, feed format, HTTPS article host and permissions
for automated use. Remove a source when those conditions change.

The editor skips feed items under 120 words. For articles longer than 7,000
characters it keeps the opening 5,000 and closing 2,000 characters, trimmed
at word boundaries. Both writing and review use the same source material.
Each new Thought aims for 160–195 words across three paragraphs covering
the story, evidence or outcome, and everyday implications. A reflection
question follows. Publication requires 140–225 words before the question,
a self-contained story and a total of at most 2,400 characters. The worker
leaves previously published and queued pieces unchanged.

A disposable Linux runner starts Qwen3 4B Instruct via llama.cpp. Model downloads
and CPU time count toward runner usage. No paid inference API key is needed.
The editor drafts original reflections, then reviews them against source excerpts
and up to 80 previous ideas. Feed metadata supplies credit, never the model.
There is no guarantee of factual accuracy, originality or exact semantic matching.
Spot-check the linked originals periodically. The model receives no account data.

Only the backend role can read discovery state or call the enqueue RPC. Queue
uniqueness checks cover canonical URLs, original titles, reflection titles and
idea strings. Similarity scoring and model review help with paraphrases.
The worker targets a buffer of 12 entries and submits up to five at once.

At 06:00 UTC the existing pg_cron job publishes up to five new pieces. It favors
publisher variety, quality and freshness. It discards candidates over 30 days
old from consideration. An empty queue leaves the existing archive intact.
Live lasts 48 hours. The first release each UTC week provides the weekly pick,
unless the reader chose a personal pin. The function still rotates the
retired Visuals table, which the app no longer shows.

## Hosted rollout

1. Confirm the target Supabase project, its backup and the existing DailyMark
   migrations through 20261021041009. Check that the existing job is active.
   Never reset a linked production database.
2. Review a dry run on the feature branch. Use a dedicated revocable backend
   key in GitHub repository Actions secrets as `SUPABASE_SERVICE_ROLE_KEY`.
   Set repository variable `SUPABASE_URL` to the HTTPS project origin.
   Keep keys out of the frontend, source, logs and GitHub variables. Restrict
   write access to this repository because workflows can access those secrets.
3. Apply [the migration](../supabase/migrations/20261217000100_thought_discovery.sql)
   once via the linked migration workflow, or run its complete SQL in the
   project's SQL Editor and reconcile migration history before a future CLI
   push. This replaces Thought recycling immediately. Never run the local seed
   or SQL test suites on production.
4. Once the hosted setup is confirmed, release the branch to main. In GitHub
   Actions choose Discover Thoughts → Run workflow. Leave the publish checkbox
   clear to inspect sample drafts. Select it to enqueue approved entries.
   Set Actions variable `THOUGHT_DISCOVERY_ENABLED` to `true` to enable the
   schedule. Preview runs deliberately omit database history.
5. Check the queue in the SQL Editor. To publish a first batch immediately after
   checking the sources, run `select * from public.promote_daily_drops(3);`.
   This also runs Visuals if it has not run today. The five-piece limit holds
   even on retries. If pg_cron is unavailable, schedule that SQL externally.

```sql
select jobname, schedule, active from cron.job where jobname='dailymark-daily-drops';
select title, source_url, source_date, quality from private.thought_queue
where released_at is null and source_date > now()-interval '30 days'
order by queued_at desc limit 12;
select * from public.daily_drop_runs where kind='thoughts' order by run_date desc limit 7;
select title, source_title, source_url, featured_week from public.thoughts
where source_title is not null order by published_at desc limit 5;
```

## Operations

To pause discovery set `THOUGHT_DISCOVERY_ENABLED` to `false`. Queued entries
can still publish. To hold a queued item, remove only its unreleased row and
remove the offending feed if appropriate. Withdrawing a published article does
not erase existing personal source snapshots. Do not delete the publication
ledger or reset dates to refill Live. If a worker fails, check publisher warnings,
model checksums, GitHub Actions settings and Supabase RPC permissions. A failed
run cannot substitute old articles for new ones.

## Local verification

Run `python3 -B -m unittest discover -s tests -p test_discovery.py`,
`npm test`, `npm run lint`, and `npm run build`. On an isolated local Supabase
stack with migrations applied run `docker exec -i supabase_db_workspace psql -U postgres -v ON_ERROR_STOP=1 < tests/discovery.sql`
and the browser suite described in AGENTS.md. The SQL tests roll back their
fixtures. The worker uses Python 3.11+ and the standard library. For a live dry
run, start the model with `bash scripts/start-editor.sh` in a Linux x64 runner
with a dedicated writable RUNNER_TEMP directory, then run `python3 scripts/discover.py`.
