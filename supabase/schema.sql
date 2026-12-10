-- Swift Home: Supabase schema
-- Run this once in the Supabase SQL editor (Dashboard → SQL → New query).
-- Also enable anonymous sign-ins: Dashboard → Authentication → Sign In / Providers → "Allow anonymous sign-ins".
--
-- Shared contract (game + dashboard):
--   * Every player signs in anonymously (supabase.auth.signInAnonymously()).
--   * Finished runs are inserted into public.runs by the player who flew them.
--   * Live play uses Realtime channel  `flight:<room>:<course_date>`  (room = 'public' or a private code).
--       presence key  = auth user id
--       presence data = { name, state: 'title' | 'flying' | 'down', score, joined_at }
--       broadcast 'pos'  = { id, name, x, y, z, roll, pitch, yaw, wl, wr, s, t }   (~10 Hz while flying)
--       broadcast 'down' = { id, name, score }                                       (once, on crash)

create table if not exists public.runs (
  id              bigint generated always as identity primary key,
  user_id         uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  name            text        not null check (char_length(name) between 2 and 24),
  room            text        not null default 'public' check (room ~ '^[a-z0-9-]{1,32}$'),
  course_date     date        not null,
  score           integer     not null check (score between 0 and 500),
  beats           integer     not null check (beats between 0 and 20000),
  distance        integer     not null check (distance >= 0),
  duration_ms     integer     not null check (duration_ms >= 0),
  chapter_reached smallint    not null check (chapter_reached between 1 and 4), -- 1..3 = chapter, 4 = reached home
  created_at      timestamptz not null default now(),
  -- plausibility: windows are 26 units apart and top speed is 22 units/s, so a window takes at least ~1.18 s
  constraint runs_plausible check (duration_ms >= score * 1100)
);

create index if not exists runs_day_score   on public.runs (course_date, score desc);
create index if not exists runs_room_day    on public.runs (room, course_date, score desc);
create index if not exists runs_created     on public.runs (created_at desc);

alter table public.runs enable row level security;

drop policy if exists "runs are public" on public.runs;
create policy "runs are public" on public.runs
  for select to anon, authenticated using (true);

drop policy if exists "players insert their own runs" on public.runs;
create policy "players insert their own runs" on public.runs
  for insert to authenticated with check (user_id = auth.uid());
-- no update / delete policies: runs are append-only

-- Best run per player per day (and per room)
create or replace view public.daily_best with (security_invoker = true) as
select distinct on (room, course_date, user_id)
  id, user_id, name, room, course_date, score, beats, distance, duration_ms, chapter_reached, created_at
from public.runs
order by room, course_date, user_id, score desc, created_at asc;

-- Live inserts for the in-game feed and the dashboard
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'runs'
  ) then
    alter publication supabase_realtime add table public.runs;
  end if;
end $$;
