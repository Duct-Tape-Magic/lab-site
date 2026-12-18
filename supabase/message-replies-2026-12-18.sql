-- ============================================================
-- REPLIES TO MESSAGES (owner, 2026-12-18): "When I send a message to a student, I want them to be able to reply.
-- If they reply, it should go into a Messages tab, similar to the Help Requests tab."
-- A student may answer a message that was sent to them, once per message. One table and one function. Idempotent; adds
-- only, changes nothing that exists. Run in the Supabase SQL editor AFTER student-messages-2026-12-12.sql (also the
-- last section of schema.sql).
--
-- Who can do what:
--   admins          read every reply, mark it read, delete it (the "admin all" policy)
--   the account     reads its own replies, and writes one through message_reply(), only to a message that was sent to
--                   it and only once; it cannot change or delete a reply, or write one any other way
--   everyone else   nothing (visitors, other students, people on an edit list)
-- Deleting the account deletes its replies. Deleting a message deletes the reply to it (the site says so before it deletes).
-- ============================================================

create table if not exists public.student_message_replies (
  id         bigint generated always as identity primary key,
  message_id bigint not null unique references public.student_messages(id) on delete cascade,   -- unique: one reply per message
  user_id    uuid not null references auth.users(id) on delete cascade,                          -- who wrote it (the account the message was for)
  body       text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now(),
  read_at    timestamptz                                                                         -- when an admin opened it; null = new
);
create index if not exists student_message_replies_user_idx on public.student_message_replies (user_id, created_at);
create index if not exists student_message_replies_new_idx on public.student_message_replies (created_at) where read_at is null;

-- New tables are not reachable through the Data API until granted (Supabase, since 2026-10-30). Row-level security
-- below still decides who sees which rows.
grant select, insert, update, delete on public.student_message_replies to anon, authenticated;
grant usage, select on sequence public.student_message_replies_id_seq to anon, authenticated;

alter table public.student_message_replies enable row level security;

drop policy if exists "admin all message replies" on public.student_message_replies;
create policy "admin all message replies" on public.student_message_replies for all using (is_admin()) with check (is_admin());
drop policy if exists "account reads own replies" on public.student_message_replies;
create policy "account reads own replies" on public.student_message_replies for select using (user_id = auth.uid());

-- The one way a student writes a reply. Runs with the table owner's rights because students have no insert policy; the
-- checks inside are the whole permission. Returns 'ok', or why not: 'not signed in', 'length', 'not yours', 'already'.
-- A reply also marks the message seen: the student has plainly read it.
create or replace function public.message_reply(p_id bigint, p_body text) returns text
language plpgsql security definer set search_path = public as $$
declare v_body text := btrim(coalesce(p_body, '')); v_new bigint;
begin
  if auth.uid() is null then return 'not signed in'; end if;
  if char_length(v_body) < 1 or char_length(v_body) > 2000 then return 'length'; end if;
  if not exists (select 1 from student_messages where id = p_id and user_id = auth.uid()) then return 'not yours'; end if;
  insert into student_message_replies (message_id, user_id, body) values (p_id, auth.uid(), v_body)
    on conflict (message_id) do nothing returning id into v_new;
  if v_new is null then return 'already'; end if;
  update student_messages set seen_at = now() where id = p_id and seen_at is null;
  return 'ok';
end $$;
revoke execute on function public.message_reply(bigint, text) from public, anon;
grant execute on function public.message_reply(bigint, text) to authenticated;
