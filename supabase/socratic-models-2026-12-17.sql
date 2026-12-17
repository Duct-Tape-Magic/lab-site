-- Socratic 1: model menu, approved testers, and replies written by a model on the owner's own computer (2026-12-17).
-- Owner: "allow users to have a drop-down menu of models that they can select", "switch models mid-chat", and "if my laptop is on,
-- then it's able to receive the command to run the Muse model". docs/SOCRATIC.md, "Models, testers and the local model".
-- Run once in the Supabase SQL editor, BEFORE deploying the socratic function. Safe to run again. Nothing here deletes or changes a
-- conversation; the one column added to oral_messages is empty for old rows.

-- 1. Who may use Socratic 1 with every model: accounts ticked one by one, and whole classes. Admins always may.
create table if not exists public.oral_testers (
  user_id  uuid primary key references auth.users(id) on delete cascade,
  added_at timestamptz not null default now()
);
create table if not exists public.oral_tester_groups (
  group_id text primary key references public.classes(id) on delete cascade,
  added_at timestamptz not null default now()
);

-- 2. Replies waiting for, or being written by, the local model. No prompt is stored here: the function builds it when the laptop asks.
--    `partial` holds the reply while it is being written and is emptied when the reply is saved in oral_messages.
create table if not exists public.oral_jobs (
  id              bigserial primary key,
  session_id      text not null references public.oral_sessions(id) on delete cascade,
  kind            text not null check (kind in ('turn', 'skip', 'end', 'warm')),
  status          text not null default 'queued' check (status in ('queued', 'running', 'checking', 'finishing', 'done', 'cancelled', 'failed')),
  prio            int  not null default 1,          -- 0 admins, testers and class codes; 1 everyone else; 2 reading ahead
  user_message_id bigint,
  message_id      bigint,
  partial         text,
  read_pct        int,
  created_at      timestamptz not null default now(),
  beat_at         timestamptz
);
create index if not exists oral_jobs_waiting on public.oral_jobs (status, prio, id);
create unique index if not exists oral_jobs_one_open on public.oral_jobs (session_id) where kind <> 'warm' and status in ('queued', 'running', 'checking', 'finishing');

-- 3. The laptop's last sign of life.
create table if not exists public.oral_worker (
  id      int primary key default 1 check (id = 1),
  seen_at timestamptz,
  phase   text
);

-- 4. Which model wrote each reply.
alter table public.oral_messages add column if not exists model text;

-- Grants and row level security. Admins keep the tester lists; jobs and the laptop's row are reached only by the function (service role).
grant select, insert, update, delete on public.oral_testers, public.oral_tester_groups to anon, authenticated;
grant select, insert, update, delete on public.oral_testers, public.oral_tester_groups, public.oral_jobs, public.oral_worker to service_role;
grant usage, select on sequence public.oral_jobs_id_seq to service_role;
revoke all on public.oral_jobs, public.oral_worker from anon, authenticated;

alter table public.oral_testers       enable row level security;
alter table public.oral_tester_groups enable row level security;
alter table public.oral_jobs          enable row level security;
alter table public.oral_worker        enable row level security;
drop policy if exists "admin testers" on public.oral_testers;
create policy "admin testers" on public.oral_testers for all using (is_admin()) with check (is_admin());
drop policy if exists "admin tester groups" on public.oral_tester_groups;
create policy "admin tester groups" on public.oral_tester_groups for all using (is_admin()) with check (is_admin());

-- 5. Nobody who is testing now is cut off: every account that has already opened a session starts out ticked. Only on the first run
--    (while the list is empty), so an account the owner unticks later is not put back by running this again.
insert into public.oral_testers (user_id)
  select distinct s.user_id from public.oral_sessions s
  where not exists (select 1 from public.oral_testers) and not exists (select 1 from public.oral_tester_groups)
on conflict do nothing;

select (select count(*) from public.oral_testers) as testers_ticked, (select count(*) from public.oral_jobs) as jobs;
