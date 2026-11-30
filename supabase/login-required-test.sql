-- Self-undoing test of the "Login required" access level (supabase/login-required-2026-11-30.sql). Run it in the Supabase
-- SQL editor AFTER that file. It is ONE statement: it builds two made-up users, folders and labs, looks at them as a
-- visitor, as a signed-in student and as an admin through the same roles the site uses, and always ends by raising
-- "LOGIN TEST RESULT …", which rolls back everything it did. It reads no real student data: every row it touches is one
-- it created. "failures: none" is a pass.
do $test$
declare
  s uuid := gen_random_uuid();   -- an ordinary signed-in student, on no access list
  a uuid := gen_random_uuid();   -- admin
  fails text[] := '{}';
  t text; ok boolean;
  ids constant text := 'l-91000000000__';
begin
  execute $f$ create or replace function public.is_admin() returns boolean language sql stable as $i$ select coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin' $i$ $f$;

  insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at) values
    (s, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'login-test-s@test.invalid', '{}', '{}', now(), now()),
    (a, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'login-test-a@test.invalid', '{"role":"admin"}', '{}', now(), now());
  insert into folders (id, parent_id, name, slug, access) values
    ('f-lt-login', null, 'lt login', 'lt-login', 'login'),
    ('f-lt-sub', 'f-lt-login', 'lt sub', 'lt-sub', 'inherit'),
    ('f-lt-pub', null, 'lt pub', 'lt-pub', 'public');
  insert into labs (id, folder_id, title, slug, status, access) values
    ('l-9100000000001', 'f-lt-sub',   'login through its folders', 'lt-l1', 'published', 'inherit'),
    ('l-9100000000002', 'f-lt-pub',   'login on the lab itself',   'lt-l2', 'published', 'login'),
    ('l-9100000000003', 'f-lt-pub',   'public',                    'lt-l3', 'published', 'inherit'),
    ('l-9100000000004', 'f-lt-login', 'public lab in login folder','lt-l4', 'published', 'public'),
    ('l-9100000000005', 'f-lt-login', 'draft in login folder',     'lt-l5', 'draft',     'inherit'),
    ('l-9100000000006', 'f-lt-login', 'admin only in login folder','lt-l6', 'published', 'admin'),
    ('l-9100000000007', 'f-lt-pub',   'accounts, nobody ticked',   'lt-l7', 'published', 'accounts');
  insert into lab_content (lab_id, content, format) select id, 'original', 'labtags' from labs where id like ids;
  insert into attachments (id, lab_id, name, path) select 'a-lt-' || right(id, 1), id, 'file', 'labs/' || id || '/x.pdf' from labs where id like ids;
  insert into item_edit_users (item_id, user_id) values ('l-9100000000002', s), ('l-9100000000007', s);

  begin insert into labs (id, folder_id, title, slug, status, access) values ('l-9100000000099', null, 'bad', 'lt-bad', 'published', 'bogus'); fails := fails || 'a made-up access value was accepted';
  exception when check_violation then null; end;

  -- ===== a visitor who is not logged in =====
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  if signed_in() then fails := fails || 'a visitor counts as logged in'; end if;
  select coalesce(string_agg(right(id, 1), '' order by id), '') into t from labs where id like ids;
  if t <> '34' then fails := fails || format('visitor sees labs %s, expected 34', t); end if;
  select coalesce(string_agg(right(lab_id, 1), '' order by lab_id), '') into t from lab_content where lab_id like ids;
  if t <> '34' then fails := fails || format('visitor reads content of %s, expected 34', t); end if;
  select coalesce(string_agg(right(lab_id, 1), '' order by lab_id), '') into t from attachments where lab_id like ids;
  if t <> '34' then fails := fails || format('visitor reads file lists of %s, expected 34', t); end if;
  select coalesce(string_agg(id, ',' order by id), '') into t from folders where id like 'f-lt-%';
  if t <> 'f-lt-pub' then fails := fails || format('visitor sees folders %s, expected f-lt-pub', t); end if;
  execute 'reset role';

  -- ===== an anonymous sign-in (not a real account), should Supabase's anonymous sign-ins ever be turned on =====
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'is_anonymous', true, 'app_metadata', json_build_object())::text, true);
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role authenticated';
  select coalesce(string_agg(right(id, 1), '' order by id), '') into t from labs where id like ids;
  if t <> '34' then fails := fails || format('an anonymous sign-in sees labs %s, expected 34', t); end if;
  select coalesce(string_agg(right(lab_id, 1), '' order by lab_id), '') into t from lab_content where lab_id like ids;
  if t <> '34' then fails := fails || format('an anonymous sign-in reads content of %s, expected 34', t); end if;
  execute 'reset role';

  -- ===== a signed-in student on no list =====
  perform set_config('request.jwt.claims', json_build_object('sub', s, 'role', 'authenticated', 'app_metadata', json_build_object())::text, true);
  perform set_config('request.jwt.claim.sub', s::text, true);
  execute 'set local role authenticated';
  if not signed_in() then fails := fails || 'a signed-in student does not count as logged in'; end if;
  select coalesce(string_agg(right(id, 1), '' order by id), '') into t from labs where id like ids;
  if t <> '1234' then fails := fails || format('student sees labs %s, expected 1234', t); end if;
  select coalesce(string_agg(right(lab_id, 1), '' order by lab_id), '') into t from lab_content where lab_id like ids;
  if t <> '1234' then fails := fails || format('student reads content of %s, expected 1234', t); end if;
  select coalesce(string_agg(right(lab_id, 1), '' order by lab_id), '') into t from attachments where lab_id like ids;
  if t <> '1234' then fails := fails || format('student reads file lists of %s, expected 1234', t); end if;
  select coalesce(string_agg(id, ',' order by id), '') into t from folders where id like 'f-lt-%';
  if t <> 'f-lt-login,f-lt-pub,f-lt-sub' then fails := fails || format('student sees folders %s, expected all three', t); end if;
  if not editor_can_edit_lab('l-9100000000002') then fails := fails || 'a listed editor cannot edit a login-required lab'; end if;
  if editor_can_edit_lab('l-9100000000007') then fails := fails || 'a listed editor can edit a lab they cannot see'; end if;
  if editor_can_edit_lab('l-9100000000001') then fails := fails || 'an unlisted student can edit a login-required lab'; end if;
  begin update lab_content set content = 'changed' where lab_id = 'l-9100000000001'; exception when others then null; end;
  execute 'reset role';
  select content into t from lab_content where lab_id = 'l-9100000000001';
  if t <> 'original' then fails := fails || 'a student changed a login-required lab'; end if;

  -- ===== an admin =====
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'app_metadata', json_build_object('role', 'admin'))::text, true);
  perform set_config('request.jwt.claim.sub', a::text, true);
  execute 'set local role authenticated';
  select coalesce(string_agg(right(id, 1), '' order by id), '') into t from labs where id like ids;
  if t <> '1234567' then fails := fails || format('admin sees labs %s, expected 1234567', t); end if;
  select coalesce(string_agg(right(lab_id, 1), '' order by lab_id), '') into t from lab_content where lab_id like ids;
  if t <> '1234567' then fails := fails || format('admin reads content of %s, expected 1234567', t); end if;
  execute 'reset role';

  raise exception 'LOGIN TEST RESULT: failures: %', case when array_length(fails, 1) is null then 'none' else array_to_string(fails, ' | ') end;
end $test$;
