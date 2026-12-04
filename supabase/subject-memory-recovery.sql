-- Private shared archive, partitioned logically by profile. No public read grants.
create table if not exists public.subject_memory_restorations (
  id text primary key, profile text not null, status text not null default 'staged'
    check (status in ('staged','active','rolled_back')),
  target_model text not null, source_manifest jsonb not null,
  state jsonb not null, bootstrap text not null, watermarks jsonb not null default '{}',
  model_verified_at timestamptz, activated_at timestamptz, created_at timestamptz not null default now()
);
create unique index if not exists subject_memory_one_active_restoration
  on public.subject_memory_restorations(profile) where status='active';
create table if not exists public.memory_archive (
  id bigint generated always as identity primary key,
  batch_id text not null references public.subject_memory_restorations(id),
  profile text not null, kind text not null, source_table text not null, source_id text not null,
  original_created_at text, record jsonb not null, search_text text not null default '',
  archived_at timestamptz not null default now(),
  unique(batch_id, source_table, source_id)
);
create index if not exists memory_archive_profile_kind on public.memory_archive(profile,batch_id,kind,id);
create index if not exists memory_archive_search on public.memory_archive using gin(to_tsvector('simple',search_text));
alter table public.subject_memory_restorations enable row level security;
alter table public.memory_archive enable row level security;
revoke all on public.subject_memory_restorations, public.memory_archive from public,anon,authenticated;
grant all on public.subject_memory_restorations, public.memory_archive to service_role;
grant usage,select on sequence public.memory_archive_id_seq to service_role;

create or replace function public.search_memory_archive(p_profile text,p_query text,p_limit integer default 8)
returns table(id text,kind text,source_table text,source_id text,original_created_at text,text text)
language sql stable security invoker set search_path=public,pg_temp as $$
  with q as (select websearch_to_tsquery('simple',left(p_query,500)) as query)
  select 'archive:'||a.id::text,a.kind,a.source_table,a.source_id,a.original_created_at,
    left(a.search_text,2400)
  from memory_archive a cross join q
  where a.profile=p_profile and numnode(q.query)>0
    and to_tsvector('simple',a.search_text) @@ q.query
  order by ts_rank_cd(to_tsvector('simple',a.search_text),q.query) desc,a.id desc
  limit greatest(1,least(p_limit,12));
$$;
revoke all on function public.search_memory_archive(text,text,integer) from public,anon,authenticated;
grant execute on function public.search_memory_archive(text,text,integer) to service_role;

-- Activation is one transaction. A failed copy/verification leaves the old lane intact.
-- No fake delivered exchange is inserted: the imported state is a labelled seed.
create or replace function public.activate_nevan_recovery(p_id text)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare r subject_memory_restorations%rowtype; t text; predicate text; max_id bigint;
  expected bigint; copied bigint; marks jsonb='{}'; cutover timestamptz;
  scoped_tables text[]:=array['core_nodes','state_cards','intentions','state_snapshots','state_vectors','meta_memory',
    'memory_atoms','causal_links','transfer_notes','subject_space_objects','subject_space_threads',
    'subject_space_relations','subject_proposals','core_change_proposals','subject_events','os_events','os_jobs','context_packets'];
begin
  perform pg_advisory_xact_lock(hashtextextended('runtime_identity:Nevan',0));
  select * into r from subject_memory_restorations where id=p_id for update;
  if not found or r.profile<>'Nevan' then raise exception 'Unknown Nevan restoration'; end if;
  if r.status='active' then return jsonb_build_object('status','active','id',p_id,'alreadyApplied',true); end if;
  if r.status<>'staged' or r.model_verified_at is null or r.model_verified_at<now()-interval '1 day' then
    raise exception 'A staged restoration with a recent successful target-model probe is required'; end if;
  if exists(select 1 from subject_memory_restorations where profile='Nevan' and status='active') then
    raise exception 'Another restoration is active'; end if;
  if exists(select 1 from context_packets where profile='Nevan' and packet->'runtimeIdentity'->>'status'='pending'
    and (packet->'runtimeIdentity'->>'leaseExpires')::timestamptz>clock_timestamp()) then
    raise exception 'Nevan has an active turn; wait for confirmed completion'; end if;
  lock table os_jobs in share row exclusive mode;
  if exists(select 1 from os_jobs where profile='Nevan' and status in ('queued','retry','running')) then
    raise exception 'Nevan cognitive jobs must finish before restoration'; end if;
  if (select count(*) from memory_archive where batch_id=p_id and profile='Nevan' and kind='recovery_reference')<>36 then
    raise exception 'Expected the verified 36-record recovery bundle'; end if;
  if jsonb_typeof(r.state->'evidence_refs') is distinct from 'array' or exists (
    select 1 from jsonb_array_elements_text(r.state->'evidence_refs') ref
    where not exists(select 1 from memory_archive a where a.profile='Nevan' and a.batch_id=p_id and 'archive:'||a.id::text=ref)
  ) then raise exception 'Unmapped restoration evidence'; end if;
  cutover=clock_timestamp();
  foreach t in array array_cat(array['episodes_Nevan','memory_chatgpt_4o_latest','facts_Nevan','reflections_Nevan'],scoped_tables) loop
    predicate=case when t=any(scoped_tables) then 'profile = ''Nevan''' else 'true' end;
    execute format('lock table public.%I in share row exclusive mode',t);
    execute format('select coalesce(max(id),0),count(*) from public.%I where %s',t,predicate) into max_id,expected;
    marks=marks||jsonb_build_object(t,max_id::text);
    execute format($q$insert into memory_archive(batch_id,profile,kind,source_table,source_id,original_created_at,record,search_text)
      select $1,'Nevan','legacy',$2,id::text,coalesce(to_jsonb(x)->>'created_at',to_jsonb(x)->>'date'),to_jsonb(x),
      concat_ws(E'\n',to_jsonb(x)->>'user_message',to_jsonb(x)->>'model_reply',to_jsonb(x)->>'content',to_jsonb(x)->>'summary',to_jsonb(x)->>'evidence',to_jsonb(x)->>'observation',to_jsonb(x)->>'notes')
      from public.%I x where %s
      on conflict(batch_id,source_table,source_id) do nothing$q$,t,predicate) using p_id,t;
    execute format('select count(*) from public.%I x join memory_archive a on a.batch_id=$1 and a.source_table=$2 and a.source_id=x.id::text where %s and a.record=to_jsonb(x)',t,replace(predicate,'profile =','x.profile ='))
      into copied using p_id,t;
    if expected<>copied then raise exception 'Archive verification failed for %',t; end if;
  end loop;
  -- The two requested live histories are physically moved only after full-row equality checks.
  delete from "episodes_Nevan";
  delete from memory_chatgpt_4o_latest;
  foreach t in array array['core_nodes','state_cards','intentions','memory_atoms','causal_links','transfer_notes',
    'subject_space_objects','subject_space_threads','subject_space_relations'] loop
    execute format('update public.%I set status=''archived'' where profile=''Nevan'' and status=''active''',t);
  end loop;
  update context_packets set packet=jsonb_set(packet,'{runtimeIdentity,status}','"superseded"')
    where profile='Nevan' and packet ? 'runtimeIdentity';
  update subject_memory_restorations set status='active',watermarks=marks,activated_at=cutover where id=p_id;
  return jsonb_build_object('id',p_id,'status','active','watermarks',marks,'activatedAt',cutover);
end;
$$;
revoke all on function public.activate_nevan_recovery(text) from public,anon,authenticated;
grant execute on function public.activate_nevan_recovery(text) to service_role;
