-- Self-undoing test of saving only what changed (supabase/entry-sync-2026-12-06.sql). Run it in the Supabase SQL editor.
-- It is ONE statement: it builds two made-up accounts, saves as each through the same roles the site uses, and always ends by
-- raising "ENTRY SYNC TEST RESULT …", which rolls back everything it did (the made-up accounts and rows, and the temporary
-- is_admin() without the dashboard exception). It reads no real student data: every row it touches is one it created.
-- "failures: none" is a pass.
do $test$
declare
  s uuid := gen_random_uuid();   -- a student
  o uuid := gen_random_uuid();   -- another student
  lab text := 'l-9300000000001';
  fails text[] := '{}';
  r jsonb; d jsonb; n int; u timestamptz;
  v0 bigint; v1 bigint; v2 bigint; v3 bigint; v4 bigint; v5 bigint; v6 bigint; v7 bigint; vo bigint;
begin
  execute $f$ create or replace function public.is_admin() returns boolean language sql stable as $i$ select coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin' $i$ $f$;

  insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at) values
    (s, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sync-test-s@test.invalid', '{}', '{}', now(), now()),
    (o, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'sync-test-o@test.invalid', '{}', '{}', now(), now());

  -- ===== as student s =====
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated', 'app_metadata', json_build_object())::text, true);
  perform set_config('request.jwt.claim.sub', s::text, true);
  execute 'set local role authenticated';

  -- nothing saved yet and nothing to write: still no row
  r := save_entry_changes(lab, '{}'::jsonb, array['x']);
  select count(*) into n from lab_entries where user_id = s and lab_id = lab;
  if n <> 0 or (r ->> 'version') is not null or (r ->> 'prev') is not null then fails := array_append(fails, format('an empty save made a row: %s', r)); end if;

  -- the first save makes the row
  r := save_entry_changes(lab, '{"a":"1","b":"2","run.r1c1":"0","run.r1c2":"0.9","run.rows":1}'::jsonb);
  v1 := (r ->> 'version')::bigint;
  select data, version, updated_at into d, v0, u from lab_entries where user_id = s and lab_id = lab;
  if (r ->> 'prev') is not null or v1 is null or v0 is distinct from v1 then fails := array_append(fails, format('first save answered %s, row version %s', r, v0)); end if;
  if d is distinct from '{"a":"1","b":"2","run.r1c1":"0","run.r1c2":"0.9","run.rows":1}'::jsonb then fails := array_append(fails, format('first save stored %s', d)); end if;
  if u is distinct from now() then fails := array_append(fails, 'the save time is not the database''s own'); end if;
  if jsonb_typeof(d -> 'run.rows') <> 'number' then fails := array_append(fails, 'a number did not stay a number'); end if;

  -- one field changed and one emptied: every other field stays exactly as it was (the recording survives)
  r := save_entry_changes(lab, '{"c":"3"}'::jsonb, array['a']);
  v2 := (r ->> 'version')::bigint;
  select data into d from lab_entries where user_id = s and lab_id = lab;
  if d is distinct from '{"b":"2","c":"3","run.r1c1":"0","run.r1c2":"0.9","run.rows":1}'::jsonb then fails := array_append(fails, format('a change-only save stored %s', d)); end if;
  if (r ->> 'prev')::bigint is distinct from v1 or v2 is null or v2 <= v1 then fails := array_append(fails, format('versions after the second save: %s (first was %s)', r, v1)); end if;

  -- a field named in both lists is written; emptying a field that is not there is harmless
  r := save_entry_changes(lab, '{"a":"back"}'::jsonb, array['a', 'never-there']);
  v3 := (r ->> 'version')::bigint;
  select data into d from lab_entries where user_id = s and lab_id = lab;
  if d ->> 'a' is distinct from 'back' or d ->> 'b' is distinct from '2' or v3 <= v2 then fails := array_append(fails, format('set-and-remove stored %s', d)); end if;

  -- the same save again changes nothing, so the version stays where it was
  r := save_entry_changes(lab, '{"a":"back"}'::jsonb);
  if (r ->> 'version')::bigint is distinct from v3 or (r ->> 'prev')::bigint is distinct from v3 then fails := array_append(fails, format('a save that changed nothing moved the version: %s', r)); end if;

  -- a page loaded before this change uploads its whole (stale) copy: it changes b, and removes NOTHING
  update lab_entries set data = '{"b":"stale"}'::jsonb, updated_at = now() - interval '1 hour' where user_id = s and lab_id = lab;
  select data, version into d, v4 from lab_entries where user_id = s and lab_id = lab;
  if d is distinct from '{"a":"back","b":"stale","c":"3","run.r1c1":"0","run.r1c2":"0.9","run.rows":1}'::jsonb then fails := array_append(fails, format('an old page''s whole-copy update stored %s', d)); end if;
  if v4 <= v3 then fails := array_append(fails, 'an old page''s update did not move the version'); end if;

  -- the same through the insert-or-update an old page really sends
  insert into lab_entries (user_id, lab_id, data, updated_at) values (s, lab, '{"e":"5"}'::jsonb, now())
    on conflict (user_id, lab_id) do update set data = excluded.data, updated_at = excluded.updated_at;
  select data, version into d, v5 from lab_entries where user_id = s and lab_id = lab;
  if d is distinct from '{"a":"back","b":"stale","c":"3","e":"5","run.r1c1":"0","run.r1c2":"0.9","run.rows":1}'::jsonb then fails := array_append(fails, format('an old page''s insert-or-update stored %s', d)); end if;
  if v5 <= v4 then fails := array_append(fails, 'an old page''s insert-or-update did not move the version'); end if;

  -- a page cannot choose its own version number
  update lab_entries set version = 1 where user_id = s and lab_id = lab;
  select version into v0 from lab_entries where user_id = s and lab_id = lab;
  if v0 is distinct from v5 then fails := array_append(fails, format('a page set the version to %s', v0)); end if;

  -- after an old-style upload, a change-only save still removes what it names (the marker of the earlier save did not stick)
  r := save_entry_changes(lab, '{}'::jsonb, array['e', 'run.r1c1', 'run.r1c2', 'run.rows']);
  v6 := (r ->> 'version')::bigint;
  select data, updated_at into d, u from lab_entries where user_id = s and lab_id = lab;
  if d is distinct from '{"a":"back","b":"stale","c":"3"}'::jsonb or v6 <= v5 or (r ->> 'prev')::bigint is distinct from v5 then fails := array_append(fails, format('removing a recording stored %s (%s)', d, r)); end if;
  if u is distinct from now() then fails := array_append(fails, 'a later save did not take the database''s time'); end if;

  -- bad input is refused
  begin perform save_entry_changes(lab, '[1,2]'::jsonb); fails := array_append(fails, 'a list was accepted as changes');
  exception when others then null; end;
  begin perform save_entry_changes('', '{"a":"1"}'::jsonb); fails := array_append(fails, 'a save without a lab was accepted');
  exception when others then null; end;
  execute 'reset role';

  -- ===== as student o: own row only =====
  perform set_config('request.jwt.claims', json_build_object('sub', o, 'role', 'authenticated', 'app_metadata', json_build_object())::text, true);
  perform set_config('request.jwt.claim.sub', o::text, true);
  execute 'set local role authenticated';
  r := save_entry_changes(lab, '{"a":"O"}'::jsonb);
  vo := (r ->> 'version')::bigint;
  if (r ->> 'prev') is not null or vo is null or vo <= v6 then fails := array_append(fails, format('the other student''s first save answered %s', r)); end if;
  select count(*) into n from lab_entries where user_id = s; if n <> 0 then fails := array_append(fails, 'a student can read another student''s entries'); end if;
  update lab_entries set data = '{"a":"hacked"}'::jsonb where user_id = s; get diagnostics n = row_count; if n <> 0 then fails := array_append(fails, 'a student changed another student''s entries'); end if;
  delete from lab_entries where user_id = s; get diagnostics n = row_count; if n <> 0 then fails := array_append(fails, 'a student deleted another student''s entries'); end if;
  execute 'reset role';
  select data into d from lab_entries where user_id = s and lab_id = lab;
  if d is distinct from '{"a":"back","b":"stale","c":"3"}'::jsonb then fails := array_append(fails, format('the first student''s row changed while the other saved: %s', d)); end if;
  select data into d from lab_entries where user_id = o and lab_id = lab;
  if d is distinct from '{"a":"O"}'::jsonb then fails := array_append(fails, format('the other student''s row holds %s', d)); end if;

  -- ===== a visitor cannot save =====
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  begin perform save_entry_changes(lab, '{"a":"visitor"}'::jsonb); fails := array_append(fails, 'a visitor could save');
  exception when others then null; end;
  execute 'reset role';
  select count(*) into n from lab_entries where lab_id = lab; if n <> 2 then fails := array_append(fails, format('rows for the test lab: %s, expected 2', n)); end if;

  -- ===== the database's own tools (move_lab_work, the backup restore, the dashboard) still replace a row exactly =====
  update lab_entries set data = '{"only":"this"}'::jsonb where user_id = s and lab_id = lab;
  select data, version into d, v7 from lab_entries where user_id = s and lab_id = lab;
  if d is distinct from '{"only":"this"}'::jsonb then fails := array_append(fails, format('an exact replacement by the database owner stored %s', d)); end if;
  if v7 <= vo then fails := array_append(fails, 'an exact replacement did not move the version'); end if;

  -- ===== Clear entries (the row is deleted), then a save: a new row, and a version no page has seen before =====
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated', 'app_metadata', json_build_object())::text, true);
  perform set_config('request.jwt.claim.sub', s::text, true);
  execute 'set local role authenticated';
  delete from lab_entries where user_id = s and lab_id = lab; get diagnostics n = row_count; if n <> 1 then fails := array_append(fails, 'a student could not clear their own entries'); end if;
  r := save_entry_changes(lab, '{"z":"1"}'::jsonb, array['only']);
  select data into d from lab_entries where user_id = s and lab_id = lab;
  if (r ->> 'prev') is not null or (r ->> 'version')::bigint <= v7 or d is distinct from '{"z":"1"}'::jsonb then fails := array_append(fails, format('a save after Clear entries answered %s and stored %s', r, d)); end if;
  execute 'reset role';

  raise exception 'ENTRY SYNC TEST RESULT: failures: %', case when array_length(fails, 1) is null then 'none' else array_to_string(fails, ' | ') end;
end $test$;
