-- Self-undoing test of messages to students (supabase/student-messages-2026-12-12.sql). Run it in the Supabase SQL
-- editor AFTER that file. It is ONE statement: it builds three made-up accounts (two students, one admin) and a made-up
-- lab, writes made-up messages, looks at them through the same roles the site uses, and always ends by raising
-- "MESSAGES TEST RESULT …", which rolls back everything it did. It reads no real message and no real student data:
-- every row it touches is one it created. "failures: none" is a pass.
do $test$
declare
  s1 uuid := gen_random_uuid();   -- the student the messages are for
  s2 uuid := gen_random_uuid();   -- another student
  a  uuid := gen_random_uuid();   -- admin
  fails text[] := '{}';
  m1 bigint; m2 bigint; m3 bigint; n int; t text; ts timestamptz;
begin
  execute $f$ create or replace function public.is_admin() returns boolean language sql stable as $i$ select coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') = 'admin' $i$ $f$;   -- the test must not count as an admin just because the SQL editor is one; rolled back with everything else

  insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at) values
    (s1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'msg-test-s1@test.invalid', '{}', '{}', now(), now()),
    (s2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'msg-test-s2@test.invalid', '{}', '{}', now(), now()),
    (a,  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'msg-test-a@test.invalid',  '{"role":"admin"}', '{}', now(), now());
  insert into labs (id, folder_id, title, slug, status, access) values ('l-9200000000001', null, 'msg test lab', 'msg-test-lab', 'published', 'public');

  -- ===== an admin writes =====
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'app_metadata', json_build_object('role', 'admin'))::text, true);
  perform set_config('request.jwt.claim.sub', a::text, true);
  execute 'set local role authenticated';
  insert into student_messages (user_id, lab_id, title, body, button) values (s1, 'l-9200000000001', 'made-up heading', 'made-up message one', 'made-up button') returning id into m1;
  insert into student_messages (user_id, body) values (s1, 'made-up message two') returning id into m2;
  insert into student_messages (user_id, body) values (s2, 'made-up message for the other student') returning id into m3;
  select count(*) into n from student_messages where id in (m1, m2, m3);
  if n <> 3 then fails := fails || format('admin reads %s of its 3 messages', n); end if;
  select sent_by::text into t from student_messages where id = m1;
  if t is distinct from a::text then fails := fails || 'the sender was not recorded'; end if;
  begin insert into student_messages (user_id, body) values (s1, ''); fails := fails || 'an empty message was accepted';
  exception when check_violation then null; end;
  begin insert into student_messages (user_id, body) values (s1, repeat('x', 2001)); fails := fails || 'a message over 2000 characters was accepted';
  exception when check_violation then null; end;
  begin insert into student_messages (user_id, title, body) values (s1, repeat('x', 121), 'x'); fails := fails || 'a heading over 120 characters was accepted';
  exception when check_violation then null; end;
  begin insert into student_messages (user_id, body, button) values (s1, 'x', repeat('x', 41)); fails := fails || 'a button word over 40 characters was accepted';
  exception when check_violation then null; end;
  execute 'reset role';

  -- ===== a visitor who is not logged in =====
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  select count(*) into n from student_messages where id in (m1, m2, m3);
  if n <> 0 then fails := fails || format('a visitor reads %s messages', n); end if;
  begin perform message_seen(m1); fails := fails || 'a visitor may call message_seen';
  exception when insufficient_privilege then null; end;
  begin insert into student_messages (user_id, body) values (s1, 'from a visitor'); fails := fails || 'a visitor wrote a message';
  exception when others then null; end;
  execute 'reset role';

  -- ===== the student the messages are for =====
  perform set_config('request.jwt.claims', json_build_object('sub', s1, 'role', 'authenticated', 'app_metadata', json_build_object())::text, true);
  perform set_config('request.jwt.claim.sub', s1::text, true);
  execute 'set local role authenticated';
  select count(*) into n from student_messages where id in (m1, m2, m3);
  if n <> 2 then fails := fails || format('the student reads %s messages, expected their own 2', n); end if;
  select count(*) into n from student_messages where id = m3;
  if n <> 0 then fails := fails || 'the student reads another student''s message'; end if;
  select title || '/' || button into t from student_messages where id = m1;
  if t is distinct from 'made-up heading/made-up button' then fails := fails || 'the student does not read the message''s own heading and button'; end if;
  update student_messages set title = 'changed by the student', button = 'changed' where id = m1;
  begin insert into student_messages (user_id, body) values (s2, 'from a student'); fails := fails || 'a student wrote a message to another student';
  exception when others then null; end;
  begin insert into student_messages (user_id, body) values (s1, 'from a student to themselves'); fails := fails || 'a student wrote a message to themselves';
  exception when others then null; end;
  update student_messages set body = 'changed by the student' where id = m1;
  delete from student_messages where id = m2;
  perform message_seen(m1);
  perform message_seen(m3);   -- not theirs: must do nothing
  execute 'reset role';
  select body into t from student_messages where id = m1;
  if t <> 'made-up message one' then fails := fails || 'the student changed the words of a message'; end if;
  select title || '/' || button into t from student_messages where id = m1;
  if t is distinct from 'made-up heading/made-up button' then fails := fails || 'the student changed the heading or the button of a message'; end if;
  select count(*) into n from student_messages where id = m2;
  if n <> 1 then fails := fails || 'the student deleted a message'; end if;
  select seen_at into ts from student_messages where id = m1;
  if ts is null then fails := fails || 'message_seen did not mark the student''s own message'; end if;
  select seen_at into ts from student_messages where id = m2;
  if ts is not null then fails := fails || 'message_seen marked a message it was not asked about'; end if;
  select seen_at into ts from student_messages where id = m3;
  if ts is not null then fails := fails || 'a student marked another student''s message as seen'; end if;

  -- ===== the other student =====
  perform set_config('request.jwt.claims', json_build_object('sub', s2, 'role', 'authenticated', 'app_metadata', json_build_object())::text, true);
  perform set_config('request.jwt.claim.sub', s2::text, true);
  execute 'set local role authenticated';
  select count(*) into n from student_messages where id in (m1, m2, m3);
  if n <> 1 then fails := fails || format('the other student reads %s messages, expected their own 1', n); end if;
  execute 'reset role';

  -- ===== the admin again: sees what was seen, and can take a message back =====
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'app_metadata', json_build_object('role', 'admin'))::text, true);
  perform set_config('request.jwt.claim.sub', a::text, true);
  execute 'set local role authenticated';
  select count(*) into n from student_messages where id in (m1, m2, m3) and seen_at is not null;
  if n <> 1 then fails := fails || format('admin sees %s messages marked seen, expected 1', n); end if;
  delete from student_messages where id = m3;
  select count(*) into n from student_messages where id = m3;
  if n <> 0 then fails := fails || 'admin could not delete a message'; end if;
  execute 'reset role';

  -- ===== deleting the lab keeps the message; deleting the account removes its messages =====
  delete from labs where id = 'l-9200000000001';
  select count(*) into n from student_messages where id = m1 and lab_id is null;
  if n <> 1 then fails := fails || 'deleting the lab did not keep the message with its lab cleared'; end if;
  delete from auth.users where id = s1;
  select count(*) into n from student_messages where id in (m1, m2);
  if n <> 0 then fails := fails || 'deleting the account left its messages behind'; end if;

  raise exception 'MESSAGES TEST RESULT: failures: %', case when array_length(fails, 1) is null then 'none' else array_to_string(fails, ' | ') end;
end $test$;
