-- ============================================================
-- SAVING ONLY WHAT CHANGED (2026-12-06). Run once in the Supabase SQL editor; safe to run again.
--
-- Until now a page uploaded its WHOLE copy of a lab on every save, and the database replaced the account's copy with it.
-- A page left open on a second device (or a second tab) therefore replaced whatever another device had saved since that
-- page was opened: a recording made on a phone could vanish when the student typed one word on a laptop.
--
-- After this:
--   * the site saves through save_entry_changes(): the fields that changed and the fields that were emptied, nothing else.
--     The database merges them into the account's copy and stamps the time itself (no device clock decides anything);
--   * every saved lab carries a version number that moves on every change, so an open page can ask "did anything change?"
--     with one tiny request (the site asks every 20 seconds while the page is on screen);
--   * a page that was loaded BEFORE this change still uploads its whole copy. That upload may add or change fields but can no
--     longer take one away: the database merges it too.
--
-- Nothing here reads, moves or deletes a student's work. lab_entries keeps its columns, its rows and its access rules.
-- Test: supabase/entry-sync-test.sql (self-undoing).
-- ============================================================

create sequence if not exists public.lab_entries_version_seq;
grant usage, select on sequence public.lab_entries_version_seq to anon, authenticated, service_role;

-- One number per saved lab; a new one from the sequence on every insert and on every change (the trigger below).
alter table public.lab_entries add column if not exists version bigint not null default nextval('public.lab_entries_version_seq');
alter sequence public.lab_entries_version_seq owned by public.lab_entries.version;

-- Runs as the caller on purpose (not security definer): current_user tells a direct upload by a page ('authenticated') from
-- the database's own functions (move_lab_work), the backup restore (service_role) and the dashboard, which must still be
-- able to replace a row exactly.
create or replace function public.lab_entries_stamp() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.version := nextval('public.lab_entries_version_seq');   -- never a number the page sent
    return new;
  end if;
  -- a page loaded before 2026-12-06 sends its whole copy: it may add or change fields, never remove one
  if current_user in ('authenticated', 'anon') and coalesce(current_setting('labsite.entry_save', true), '') <> '1' then
    new.data := coalesce(old.data, '{}'::jsonb) || coalesce(new.data, '{}'::jsonb);
  end if;
  if new.data is distinct from old.data or new.user_id is distinct from old.user_id or new.lab_id is distinct from old.lab_id then
    new.version := nextval('public.lab_entries_version_seq');
  else
    new.version := old.version;
  end if;
  return new;
end $$;

drop trigger if exists lab_entries_stamp on public.lab_entries;
create trigger lab_entries_stamp before insert or update on public.lab_entries
  for each row execute function public.lab_entries_stamp();

-- The site's save. p_set: { field: value, … } to write; p_remove: fields that were emptied. A field in both is written.
-- Runs as the caller, so the table's own rule ("own entries") still decides: an account reaches only its own row.
-- Returns { prev, version, updated_at }: prev is the row's version just before this save (null when the row was new), so a
-- page can tell whether another device saved in between (prev differs from the version the page last saw).
create or replace function public.save_entry_changes(p_lab_id text, p_set jsonb default '{}'::jsonb, p_remove text[] default '{}'::text[])
returns jsonb
language plpgsql set search_path = public as $$
declare
  uid    uuid   := auth.uid();
  v_set  jsonb  := coalesce(p_set, '{}'::jsonb);
  v_rm   text[] := coalesce(p_remove, '{}'::text[]);
  v_prev bigint; v_new bigint; v_at timestamptz := now();
begin
  if uid is null then raise exception 'Sign in to save.'; end if;
  if p_lab_id is null or p_lab_id = '' then raise exception 'No lab was named.'; end if;
  if jsonb_typeof(v_set) <> 'object' then raise exception 'The changes must be an object of fields.'; end if;

  perform set_config('labsite.entry_save', '1', true);   -- tells the trigger this is a change-only save (this transaction only)
  select version into v_prev from lab_entries where user_id = uid and lab_id = p_lab_id for update;
  if found then
    update lab_entries set data = (coalesce(data, '{}'::jsonb) - v_rm) || v_set, updated_at = v_at
      where user_id = uid and lab_id = p_lab_id returning version into v_new;
  elsif v_set <> '{}'::jsonb then
    begin
      insert into lab_entries (user_id, lab_id, data, updated_at) values (uid, p_lab_id, v_set, v_at) returning version into v_new;
    exception when unique_violation then   -- another device created the row at the same moment: merge into it instead
      select version into v_prev from lab_entries where user_id = uid and lab_id = p_lab_id for update;
      update lab_entries set data = (coalesce(data, '{}'::jsonb) - v_rm) || v_set, updated_at = v_at
        where user_id = uid and lab_id = p_lab_id returning version into v_new;
    end;
  end if;   -- nothing saved yet and nothing to write: there is still no row
  perform set_config('labsite.entry_save', '', true);
  return jsonb_build_object('prev', v_prev, 'version', v_new, 'updated_at', v_at);
end $$;
revoke execute on function public.save_entry_changes(text, jsonb, text[]) from public, anon;
grant execute on function public.save_entry_changes(text, jsonb, text[]) to authenticated;

notify pgrst, 'reload schema';
