-- "Login required" access level (2026-11-30). Owner: "an option for labs called 'login required' where basically if the
-- student logs in with any account it gives them access, but does not give people who are signed out access".
-- A lab or folder set to 'login' behaves like 'accounts' with everybody ticked: any signed-in account (class code or
-- Google) sees and opens it; a visitor who is not logged in is never sent it (catalogue row, content or file list).
-- Run once in the Supabase SQL editor. Safe to run again. Nothing here touches student work.

-- 1. Let the two access columns hold the new value (the old check constraints are found by what they say, not by name).
do $$
declare r record;
begin
  for r in select c.conname, c.conrelid::regclass as tbl from pg_constraint c
           where c.contype = 'c' and c.conrelid in ('public.folders'::regclass, 'public.labs'::regclass)
             and pg_get_constraintdef(c.oid) like '%access%' and pg_get_constraintdef(c.oid) like '%inherit%' loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;
end $$;
alter table public.folders add constraint folders_access_check check (access in ('inherit','public','password','accounts','login','admin'));
alter table public.labs    add constraint labs_access_check    check (access in ('inherit','public','password','accounts','login','admin'));

-- 2. "Logged in" = the request carries a real account. (Supabase's anonymous sign-ins are off; if they are ever turned on,
--    such a visitor still does not count.)
create or replace function public.signed_in() returns boolean
language sql stable set search_path = public as $$
  select auth.uid() is not null and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
$$;
grant execute on function public.signed_in() to anon, authenticated, service_role;

-- 3. Catalogue rows (folders and labs): the two policies call this.
create or replace function public.item_visible(p_level text, p_governing_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when is_admin() then true
    when p_level = 'admin' then false
    when p_level = 'accounts' then student_allowed(p_governing_id)
    when p_level = 'login' then signed_in()
    else true end
$$;

-- 4. Lab content and the file list. (alter policy swaps the rule in one step; the policy is never absent.)
alter policy "read public content" on public.lab_content
  using (is_admin() or exists (
    select 1 from labs l where l.id = lab_content.lab_id and lab_is_live(l.status, l.publish_at)
      and (select r.level = 'public' or (r.level = 'accounts' and student_allowed(r.governing_id)) or (r.level = 'login' and signed_in())
           from resolve_access(l.id) r)));

alter policy "read public attachments" on public.attachments
  using (is_admin() or exists (
    select 1 from labs l where l.id = attachments.lab_id and lab_is_live(l.status, l.publish_at)
      and (select r.level = 'public' or (r.level = 'accounts' and student_allowed(r.governing_id)) or (r.level = 'login' and signed_in())
           from resolve_access(l.id) r)));

-- 5. Editors: what an ORDINARY user may see (an editor must be able to see an item to edit it; see editors-2026-11-22.sql).
create or replace function public.plain_visible(p_level text, p_governing_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(p_level = 'public' or (p_level = 'accounts' and student_allowed(p_governing_id)) or (p_level = 'login' and signed_in()), false)
$$;
revoke execute on function public.plain_visible(text, text) from public, anon, authenticated;
