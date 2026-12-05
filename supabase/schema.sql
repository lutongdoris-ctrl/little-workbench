-- Run this file in the Supabase SQL editor for the workbench project.

create table if not exists public.workbench_records (
  user_id uuid not null references auth.users(id) on delete cascade,
  key text not null,
  value jsonb not null,
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

create table if not exists public.workbench_sync (
  user_id uuid not null references auth.users(id) on delete cascade,
  key text not null,
  revision bigint not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);

create table if not exists public.diary_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  auth jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.diary_entries (
  user_id uuid not null references auth.users(id) on delete cascade,
  entry_date date not null,
  encrypted jsonb,
  revision bigint not null default 1,
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, entry_date)
);

create table if not exists public.diary_sync (
  user_id uuid not null references auth.users(id) on delete cascade,
  entry_date date not null,
  revision bigint not null,
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, entry_date)
);

create table if not exists public.diary_media (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null,
  entry_date date not null,
  iv text not null,
  storage_path text not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

alter table public.workbench_records enable row level security;
alter table public.workbench_sync enable row level security;
alter table public.diary_profiles enable row level security;
alter table public.diary_entries enable row level security;
alter table public.diary_sync enable row level security;
alter table public.diary_media enable row level security;

grant select, insert, update, delete on public.workbench_records to authenticated;
grant select, insert, update, delete on public.workbench_sync to authenticated;
grant select, insert, update, delete on public.diary_profiles to authenticated;
grant select, insert, update, delete on public.diary_entries to authenticated;
grant select, insert, update, delete on public.diary_sync to authenticated;
grant select, insert, update, delete on public.diary_media to authenticated;

drop policy if exists "workbench_records_owner" on public.workbench_records;
create policy "workbench_records_owner" on public.workbench_records
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "workbench_sync_owner" on public.workbench_sync;
create policy "workbench_sync_owner" on public.workbench_sync
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "diary_profiles_owner" on public.diary_profiles;
create policy "diary_profiles_owner" on public.diary_profiles
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "diary_entries_owner" on public.diary_entries;
create policy "diary_entries_owner" on public.diary_entries
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "diary_sync_owner" on public.diary_sync;
create policy "diary_sync_owner" on public.diary_sync
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "diary_media_owner" on public.diary_media;
create policy "diary_media_owner" on public.diary_media
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

create or replace function public.save_workbench_record(
  p_key text,
  p_value jsonb,
  p_expected_revision bigint
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  saved public.workbench_records%rowtype;
  current_record public.workbench_records%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if p_key not in (
    'xiaozhangben-v1', 'daily-quadrant-todos-v1', 'daily-quadrant-routines-v1',
    'vocabulary-cards-progress-v1', 'review-notes-v1', 'little-workbench-theme-v1'
  ) then raise exception 'Invalid storage key'; end if;
  if p_expected_revision < 0 then raise exception 'Invalid revision'; end if;

  if p_expected_revision = 0 then
    insert into public.workbench_records (user_id, key, value)
    values (auth.uid(), p_key, p_value)
    on conflict (user_id, key) do nothing
    returning * into saved;
  else
    update public.workbench_records
    set value = p_value, revision = revision + 1, updated_at = now()
    where user_id = auth.uid() and key = p_key and revision = p_expected_revision
    returning * into saved;
  end if;

  if saved.user_id is not null then
    insert into public.workbench_sync (user_id, key, revision, updated_at)
    values (saved.user_id, saved.key, saved.revision, saved.updated_at)
    on conflict (user_id, key) do update
    set revision = excluded.revision, updated_at = excluded.updated_at;
    return jsonb_build_object('ok', true, 'revision', saved.revision);
  end if;

  select * into current_record from public.workbench_records
  where user_id = auth.uid() and key = p_key;
  return jsonb_build_object(
    'ok', false, 'conflict', true,
    'revision', coalesce(current_record.revision, 0),
    'value', current_record.value
  );
end;
$$;

create or replace function public.save_diary_entry(
  p_entry_date date,
  p_encrypted jsonb,
  p_expected_revision bigint,
  p_deleted boolean default false
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  saved public.diary_entries%rowtype;
  current_record public.diary_entries%rowtype;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if p_expected_revision < 0 then raise exception 'Invalid revision'; end if;
  if not p_deleted and p_encrypted is null then raise exception 'Encrypted entry required'; end if;

  if p_expected_revision = 0 then
    insert into public.diary_entries (user_id, entry_date, encrypted, deleted)
    values (auth.uid(), p_entry_date, p_encrypted, p_deleted)
    on conflict (user_id, entry_date) do nothing
    returning * into saved;
  else
    update public.diary_entries
    set encrypted = p_encrypted, deleted = p_deleted, revision = revision + 1, updated_at = now()
    where user_id = auth.uid() and entry_date = p_entry_date and revision = p_expected_revision
    returning * into saved;
  end if;

  if saved.user_id is not null then
    insert into public.diary_sync (user_id, entry_date, revision, deleted, updated_at)
    values (saved.user_id, saved.entry_date, saved.revision, saved.deleted, saved.updated_at)
    on conflict (user_id, entry_date) do update
    set revision = excluded.revision, deleted = excluded.deleted, updated_at = excluded.updated_at;
    return jsonb_build_object('ok', true, 'revision', saved.revision);
  end if;

  select * into current_record from public.diary_entries
  where user_id = auth.uid() and entry_date = p_entry_date;
  return jsonb_build_object(
    'ok', false, 'conflict', true,
    'revision', coalesce(current_record.revision, 0),
    'encrypted', current_record.encrypted,
    'deleted', coalesce(current_record.deleted, false)
  );
end;
$$;

revoke all on function public.save_workbench_record(text, jsonb, bigint) from public;
revoke all on function public.save_diary_entry(date, jsonb, bigint, boolean) from public;
grant execute on function public.save_workbench_record(text, jsonb, bigint) to authenticated;
grant execute on function public.save_diary_entry(date, jsonb, bigint, boolean) to authenticated;

insert into storage.buckets (id, name, public)
values ('diary-media', 'diary-media', false)
on conflict (id) do update set public = false;

drop policy if exists "diary_media_select_owner" on storage.objects;
create policy "diary_media_select_owner" on storage.objects for select to authenticated
  using (bucket_id = 'diary-media' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "diary_media_insert_owner" on storage.objects;
create policy "diary_media_insert_owner" on storage.objects for insert to authenticated
  with check (bucket_id = 'diary-media' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "diary_media_update_owner" on storage.objects;
create policy "diary_media_update_owner" on storage.objects for update to authenticated
  using (bucket_id = 'diary-media' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'diary-media' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "diary_media_delete_owner" on storage.objects;
create policy "diary_media_delete_owner" on storage.objects for delete to authenticated
  using (bucket_id = 'diary-media' and (storage.foldername(name))[1] = auth.uid()::text);

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'workbench_sync') then
    alter publication supabase_realtime add table public.workbench_sync;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'diary_sync') then
    alter publication supabase_realtime add table public.diary_sync;
  end if;
end;
$$;
