-- Self-undoing test of replies to messages (supabase/message-replies-2026-12-18.sql). Run it in the Supabase SQL editor
-- AFTER that file. It is ONE statement: it builds three made-up accounts (two students, one admin), writes made-up
-- messages and replies, looks at them through the same roles the site uses, and always ends by raising
-- "REPLIES TEST RESULT …", which rolls back everything it did. It reads no real message, no real reply and no real
-- student data: every row it touches is one it created. "failures: none" is a pass.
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
    (s1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'reply-test-s1@test.invalid', '{}', '{}', now(), now()),
    (s2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'reply-test-s2@test.invalid', '{}', '{}', now(), now()),
    (a,  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'reply-test-a@test.invalid',  '{"role":"admin"}', '{}', now(), now());

  -- ===== an admin writes three messages =====
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'app_metadata', json_build_object('role', 'admin'))::text, true);
  perform set_config('request.jwt.claim.sub', a::text, true);
  execute 'set local role authenticated';
  insert into student_messages (user_id, body) values (s1, 'made-up message one') returning id into m1;
  insert into student_messages (user_id, body) values (s1, 'made-up message two') returning id into m2;
  insert into student_messages (user_id, body) values (s2, 'made-up message for the other student') returning id into m3;
  execute 'reset role';

  -- ===== a visitor who is not logged in =====
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  perform set_config('request.jwt.claim.sub', '', true);
  execute 'set local role anon';
  begin perform message_reply(m1, 'from a visitor'); fails := fails || 'a visitor may call message_reply';
  exception when insufficient_privilege then null; end;
  begin insert into student_message_replies (message_id, user_id, body) values (m1, s1, 'from a visitor'); fails := fails || 'a visitor wrote a reply';
  exception when others then null; end;
  select count(*) into n from student_message_replies where message_id in (m1, m2, m3);
  if n <> 0 then fails := fails || format('a visitor reads %s replies', n); end if;
  execute 'reset role';

  -- ===== the student the messages are for =====
  perform set_config('request.jwt.claims', json_build_object('sub', s1, 'role', 'authenticated', 'app_metadata', json_build_object())::text, true);
  perform set_config('request.jwt.claim.sub', s1::text, true);
  execute 'set local role authenticated';
  t := message_reply(m1, '');                      if t <> 'length'    then fails := fails || format('an empty reply returned %s', t); end if;
  t := message_reply(m1, '   ');                   if t <> 'length'    then fails := fails || format('a reply of spaces returned %s', t); end if;
  t := message_reply(m1, repeat('x', 2001));       if t <> 'length'    then fails := fails || format('a reply over 2000 characters returned %s', t); end if;
  t := message_reply(m3, 'to a message not mine'); if t <> 'not yours' then fails := fails || format('a reply to another student''s message returned %s', t); end if;
  t := message_reply(-1, 'to no message');         if t <> 'not yours' then fails := fails || format('a reply to a message that does not exist returned %s', t); end if;
  t := message_reply(m1, '  made-up reply one  '); if t <> 'ok'        then fails := fails || format('the student''s reply returned %s', t); end if;
  t := message_reply(m1, 'a second reply');        if t <> 'already'   then fails := fails || format('a second reply to the same message returned %s', t); end if;
  begin insert into student_message_replies (message_id, user_id, body) values (m2, s1, 'written straight into the table'); fails := fails || 'a student wrote a reply without the function';
  exception when others then null; end;
  select count(*) into n from student_message_replies where message_id in (m1, m2, m3);
  if n <> 1 then fails := fails || format('the student reads %s replies, expected their own 1', n); end if;
  update student_message_replies set body = 'changed by the student', read_at = now() where message_id = m1;
  delete from student_message_replies where message_id = m1;
  execute 'reset role';
  select body into t from student_message_replies where message_id = m1;
  if t is distinct from 'made-up reply one' then fails := fails || format('the reply is stored as "%s" (changed, deleted, or not trimmed)', coalesce(t, 'nothing')); end if;
  select read_at into ts from student_message_replies where message_id = m1;
  if ts is not null then fails := fails || 'the student marked their own reply as read'; end if;
  select seen_at into ts from student_messages where id = m1;
  if ts is null then fails := fails || 'replying did not mark the message seen'; end if;
  select seen_at into ts from student_messages where id = m2;
  if ts is not null then fails := fails || 'replying marked a message that was not replied to'; end if;
  select count(*) into n from student_message_replies where message_id in (m2, m3);
  if n <> 0 then fails := fails || 'a refused reply was stored'; end if;

  -- ===== the other student =====
  perform set_config('request.jwt.claims', json_build_object('sub', s2, 'role', 'authenticated', 'app_metadata', json_build_object())::text, true);
  perform set_config('request.jwt.claim.sub', s2::text, true);
  execute 'set local role authenticated';
  select count(*) into n from student_message_replies where message_id in (m1, m2, m3);
  if n <> 0 then fails := fails || format('the other student reads %s replies that are not theirs', n); end if;
  t := message_reply(m1, 'to the first student''s message'); if t <> 'not yours' then fails := fails || format('the other student''s reply to the first student''s message returned %s', t); end if;
  t := message_reply(m3, 'made-up reply from the other student'); if t <> 'ok' then fails := fails || format('the other student''s own reply returned %s', t); end if;
  execute 'reset role';

  -- ===== the admin: reads both replies, marks one read, deletes a message and its reply goes with it =====
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'app_metadata', json_build_object('role', 'admin'))::text, true);
  perform set_config('request.jwt.claim.sub', a::text, true);
  execute 'set local role authenticated';
  select count(*) into n from student_message_replies where message_id in (m1, m2, m3);
  if n <> 2 then fails := fails || format('admin reads %s replies, expected 2', n); end if;
  select count(*) into n from student_message_replies where message_id in (m1, m2, m3) and read_at is null;
  if n <> 2 then fails := fails || format('%s replies are new, expected 2', n); end if;
  update student_message_replies set read_at = now() where user_id = s1 and read_at is null;
  select count(*) into n from student_message_replies where message_id in (m1, m2, m3) and read_at is null;
  if n <> 1 then fails := fails || format('after reading one account''s replies %s are new, expected 1', n); end if;
  delete from student_messages where id = m3;
  select count(*) into n from student_message_replies where message_id = m3;
  if n <> 0 then fails := fails || 'deleting a message left its reply behind'; end if;
  execute 'reset role';

  -- ===== deleting the account removes its replies =====
  delete from auth.users where id = s1;
  select count(*) into n from student_message_replies where user_id = s1;
  if n <> 0 then fails := fails || 'deleting the account left its replies behind'; end if;

  raise exception 'REPLIES TEST RESULT: failures: %', case when array_length(fails, 1) is null then 'none' else array_to_string(fails, ' | ') end;
end $test$;
