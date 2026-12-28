-- Private Nevan recall. Never expose a caller-selected profile.
create function public.nevan_episode_find_v1(p_query text)
returns table(ref text, happened text, excerpt text)
language sql stable security invoker set search_path = pg_catalog,public as $$
 with q as (
   select lower(replace(trim(left(p_query,200)),chr(769),'')) phrase
 ), terms as (
   select phrase,regexp_split_to_array(phrase,'[[:space:]]+') words from q
   where length(phrase)>=2
 ), docs as (
   select 'e:'||id k,date::text d,replace(concat_ws(E'\n',user_message,model_reply),chr(769),'') body, id n,0 tier
   from public."episodes_Nevan"
   union all
   select 'a:'||id,original_created_at::text,search_text,id,1
   from public.memory_archive where profile='Nevan' and source_table='episodes_Nevan'
   and to_tsvector('simple',search_text) @@ plainto_tsquery('simple',replace(left(p_query,200),chr(769),''))
 ), hits as (
   select k,d,body,n,tier,strpos(lower(body),phrase) pos,words[1] anchor
   from docs cross join terms
   where strpos(lower(body),words[1])>0 and not exists
   (select from unnest(words[2:]) w where strpos(lower(body),w)=0)
 )
 select k,d,substring(body from greatest(1,coalesce(nullif(pos,0),strpos(lower(body),anchor))-115) for 340)
 from hits order by (pos>0) desc,tier,n desc limit 6
$$;

create function public.nevan_episode_read_v1(p_ref text)
returns jsonb language sql stable security invoker set search_path = pg_catalog,public as $$
 with ep as (
   select id,to_jsonb(e) r from public."episodes_Nevan" e where 'e:'||id=p_ref
   union all
   select source_id::bigint,record from public.memory_archive
   where profile='Nevan' and source_table='episodes_Nevan' and source_id ~ '^[0-9]+$'
   and id=case when p_ref ~ '^a:[0-9]{1,18}$' then substr(p_ref,3)::bigint end
 ), ev as (
   select o.id,o.created_at,o.source,o.trigger_name from public.os_events o join ep on o.episode_id=ep.id
   where o.profile='Nevan' and o.episode_table='episodes_Nevan' and o.chat_scope='private'
 ), se as (
   select s.id,s.created_at,s.related_event_ids,s.causal_parent_event_id,s.metadata->>'contextPacketId' packet_id
   from public.subject_events s join ep on s.episode_id=ep.id
   where s.profile='Nevan' and s.episode_table='episodes_Nevan' and s.chat_scope='private'
 ), linked as (
   select 'snapshot' kind,to_jsonb(x) data from public.state_snapshots x
   where x.profile='Nevan' and x.event_id in (select id from ev)
   union all
   select 'context',to_jsonb(x) from public.context_packets x
   where x.profile='Nevan' and x.chat_scope='private' and x.id::text in (select packet_id from se)
   union all
   select 'state_vectors',to_jsonb(x) from public.state_vectors x cross join ep where x.profile='Nevan'
   and (x.episode_id=ep.id or x.event_id in (select id from ev) or ep.id=any(x.derived_from_episode_ids)
   or x.derived_from_event_ids && array(select id from ev))
   union all
   select 'state_cards',to_jsonb(x) from public.state_cards x cross join ep where x.profile='Nevan'
   and (ep.id=any(x.derived_from_episode_ids)
   or x.derived_from_event_ids && array(select id from ev))
   union all
   select 'causal_links',to_jsonb(x) from public.causal_links x cross join ep where x.profile='Nevan'
   and (ep.id=any(x.derived_from_episode_ids)
   or x.derived_from_event_ids && array(select id from ev))
   union all
   select 'memory_atoms',to_jsonb(x) from public.memory_atoms x cross join ep where x.profile='Nevan'
   and (ep.id=any(x.derived_from_episode_ids)
   or x.derived_from_event_ids && array(select id from ev))
   union all
   select 'intentions',to_jsonb(x) from public.intentions x cross join ep where x.profile='Nevan'
   and (ep.id=any(x.derived_from_episode_ids)
   or x.derived_from_event_ids && array(select id from ev))
   union all
   select 'transfer_notes',to_jsonb(x) from public.transfer_notes x cross join ep where x.profile='Nevan'
   and (ep.id=any(x.derived_from_episode_ids)
   or x.derived_from_event_ids && array(select id from ev))
 )
 select jsonb_build_object('ref',p_ref,'episode',r,'events',(select jsonb_agg(ev) from ev),
   'subject_events',(select jsonb_agg(se) from se),
   'linked',coalesce((select jsonb_agg(linked order by kind,data->>'id') from linked),'[]'::jsonb))
 from ep
$$;
revoke all on function public.nevan_episode_find_v1(text),public.nevan_episode_read_v1(text) from public,anon,authenticated;
grant execute on function public.nevan_episode_find_v1(text),public.nevan_episode_read_v1(text) to service_role;
