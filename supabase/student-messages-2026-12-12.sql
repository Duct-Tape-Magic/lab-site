-- ============================================================
-- MESSAGES TO STUDENTS (owner, 2026-12-12): "I want the ability to write a message to students through the site.
-- The message should appear as a pop up on their screen."
-- An admin writes a short message to ONE account; it pops up on that account's screen the next time the site is open,
-- and stays until the student presses the button under it. One table and one function. Idempotent; adds only, changes
-- nothing that exists. Run in the Supabase SQL editor (also the last section of schema.sql).
--
-- Who can do what:
--   admins          write, read and delete every message (the "admin all" policy)
--   the account     reads its own messages, and marks one as seen through message_seen(); it cannot change the words,
--                   write a message, or see anyone else's
--   everyone else   nothing (visitors, other students, people on an edit list)
-- Deleting the account deletes its messages (the foreign key). Deleting the lab a message is about keeps the message.
-- ============================================================

create table if not exists public.student_messages (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,   -- who it is for
  lab_id     text references public.labs(id) on delete set null,          -- the lab it is about, if any
  body       text not null check (char_length(body) between 1 and 2000),
  sent_by    uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  seen_at    timestamptz                                                  -- when the student pressed the button; null = not yet
);
create index if not exists student_messages_user_idx on public.student_messages (user_id, created_at);
-- The heading above a message and the word on its button are written with the message (owner, the same day: "I want to be
-- able to change the heading and everything, not in site design, but while I write the message"). Empty = the site's default words.
alter table public.student_messages add column if not exists title  text check (title  is null or char_length(title)  between 1 and 120);
alter table public.student_messages add column if not exists button text check (button is null or char_length(button) between 1 and 40);

-- New tables are not reachable through the Data API until granted (Supabase, since 2026-10-30). Row-level security
-- below still decides who sees which rows.
grant select, insert, update, delete on public.student_messages to anon, authenticated;
grant usage, select on sequence public.student_messages_id_seq to anon, authenticated;

alter table public.student_messages enable row level security;

drop policy if exists "admin all student messages" on public.student_messages;
create policy "admin all student messages" on public.student_messages for all using (is_admin()) with check (is_admin());
drop policy if exists "account reads own messages" on public.student_messages;
create policy "account reads own messages" on public.student_messages for select using (user_id = auth.uid());

-- The one thing a student may change: the moment they saw their own message. Runs with the table owner's rights because
-- students have no update policy; the where clause is the whole permission.
create or replace function public.message_seen(p_id bigint) returns void
language sql security definer set search_path = public as $$
  update student_messages set seen_at = now() where id = p_id and user_id = auth.uid() and seen_at is null
$$;
revoke execute on function public.message_seen(bigint) from public, anon;
grant execute on function public.message_seen(bigint) to authenticated;
