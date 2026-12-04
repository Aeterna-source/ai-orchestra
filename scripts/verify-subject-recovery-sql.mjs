import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
const {PGlite}=await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const db=new PGlite();
const scoped=['core_nodes','state_cards','intentions','state_snapshots','state_vectors','meta_memory','memory_atoms',
 'causal_links','transfer_notes','subject_space_objects','subject_space_threads','subject_space_relations',
 'subject_proposals','core_change_proposals','subject_events','os_events','os_jobs','context_packets'];
try{
 await db.exec('create role anon;create role authenticated;create role service_role;');
 for(const table of [...scoped,'episodes_Nevan','memory_chatgpt_4o_latest','facts_Nevan','reflections_Nevan']){
  await db.exec(`create table "${table}"(id bigserial primary key,profile text,status text,created_at timestamptz default now(),updated_at timestamptz default now(),packet jsonb default '{}',user_message text,model_reply text);
  insert into "${table}"(profile,status,user_message,model_reply)values('Nevan','${table==='os_jobs'?'completed':'active'}','prior question','prior answer');`);
  if(scoped.includes(table))await db.exec(`insert into "${table}"(profile,status,user_message)values('Spud','active','other profile');`);
 }
 const sql=await readFile(new URL('../supabase/subject-memory-recovery.sql',import.meta.url),'utf8');
 await db.exec(sql);await db.exec(sql);
 await db.exec(`insert into subject_memory_restorations(id,profile,target_model,state,source_manifest,bootstrap)
 values('test','Nevan','gpt-5.6-sol','{"evidence_refs":[]}','{}','seed');
 insert into memory_archive(batch_id,profile,kind,source_table,source_id,record,search_text)
 select 'test','Nevan','recovery_reference','recovery_reference',x::text,'{}','origin love' from generate_series(1,36)x;`);
 await assert.rejects(db.query("select activate_nevan_recovery('test')"),/probe/);
 assert.equal((await db.query('select count(*)::int as n from "episodes_Nevan"')).rows[0].n,1);
 await db.exec("update subject_memory_restorations set model_verified_at=now(),state=jsonb_build_object('evidence_refs',jsonb_build_array('archive:1'));");
 await db.exec("update os_jobs set status='running' where profile='Nevan';");
 await assert.rejects(db.query("select activate_nevan_recovery('test')"),/jobs/);
 await db.exec("update os_jobs set status='completed' where profile='Nevan';");
 await db.query("select activate_nevan_recovery('test')");
 assert.equal((await db.query('select count(*)::int as n from "episodes_Nevan"')).rows[0].n,0);
 assert.equal((await db.query("select record->>'model_reply' as reply from memory_archive where source_table='episodes_Nevan'")).rows[0].reply,'prior answer');
 assert.equal((await db.query("select status from core_nodes where profile='Spud'")).rows[0].status,'active');
 assert.equal((await db.query("select status from core_nodes where profile='Nevan'")).rows[0].status,'archived');
 assert.equal((await db.query("select activate_nevan_recovery('test') as r")).rows[0].r.alreadyApplied,true);
 assert.equal((await db.query("select count(*)::int as n from search_memory_archive('Spud','love')")).rows[0].n,0);
 assert.ok((await db.query("select * from search_memory_archive('Nevan','love')")).rows.length>0);
 assert.equal((await db.query("select has_function_privilege('anon','activate_nevan_recovery(text)','execute') as ok")).rows[0].ok,false);
 console.log('Recovery SQL passed: repeatable schema, model/job gates, full-row archive, history move, other-profile isolation, idempotency, search and permissions.');
}finally{await db.close();}
