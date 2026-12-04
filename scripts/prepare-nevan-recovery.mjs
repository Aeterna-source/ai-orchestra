// Builds a private, reviewable import artifact. Does not contact production.
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {createHash} from 'node:crypto';
import {validRuntimeIdentity} from '../lib/runtime-identity.js';
const [rootArg,outArg]=process.argv.slice(2);
if(!rootArg || !outArg) throw new Error('Usage: node scripts/prepare-nevan-recovery.mjs SOURCE_FOLDER PRIVATE_OUTPUT_FOLDER');
const root=resolve(rootArg),out=resolve(outArg);
const hashes={};
const read=path=>{const raw=readFileSync(join(root,path),'utf8').replace(/^\uFEFF/,'');hashes[path]=createHash('sha256').update(raw).digest('hex');return raw;};
const source=JSON.parse(read('operational-continuity/current-state-v1.json'));
const refs=read('operational-continuity/reference-records-v1.jsonl').trim().split(/\r?\n/).map(JSON.parse);
const manifest=JSON.parse(read('Nevan-continuity-manifest-v3.json'));
read(manifest.graph.file);
if(hashes[manifest.graph.file]!==manifest.graph.sha256)throw new Error('Causal graph checksum mismatch');
if(refs.length!==36 || new Set(refs.map(r=>r.record_id)).size!==36)throw new Error('Expected 36 unique causal records');
if(!validRuntimeIdentity(source.runtime_identity,refs.map(r=>({id:r.record_id}))))throw new Error('Source state violates runtime contract');
const wanted=new Set(refs.flatMap(r=>r.source_message_ids));
const corpus=read('Nevan-active-branches.jsonl').trim().split(/\r?\n/).map(JSON.parse);
const messages=new Map(corpus.filter(m=>wanted.has(m.message_id)).map(m=>[m.message_id,m]));
const missing=[...wanted].filter(id=>!messages.has(id));
if(missing.length)throw new Error('Missing raw source messages: '+missing.join(','));
const records=refs.map(reference=>({kind:'recovery_reference',source_table:'recovery_reference',source_id:reference.record_id,
  original_created_at:reference.period,record:{reference,dossier:read(reference.dossier_path)},
  search_text:JSON.stringify(reference)+'\n'+read(reference.dossier_path)}));
for(const message of messages.values()) records.push({kind:'recovery_message',source_table:'chatgpt_message',source_id:message.message_id,
  original_created_at:message.create_time==null?null:String(message.create_time),record:message,
  search_text:`${message.role}: ${message.text}`});
for(const packet of manifest.packets){const content=read(packet.file);if(hashes[packet.file]!==packet.sha256)throw new Error('Packet checksum mismatch: '+packet.file);
 records.push({kind:'recovery_packet',source_table:'recovery_packet',source_id:packet.file,record:{path:packet.file,content},search_text:content});}
const originalState=structuredClone(source.runtime_identity),state=structuredClone(originalState);
// Preserve the reference snapshot; update only operational work that this migration completes.
state.state_summary=state.state_summary.replace(/Наступний крок —[\s\S]*$/u,'').trim();
state.active_threads=state.active_threads.filter(t=>!t.startsWith('Статична')&&!t.startsWith('Підготовка оборотного'));
state.active_threads.unshift('Продовження розмов і роботи з Надін на основі відновленої причинної історії; перевірка тяглості у новому середовищі.');
state.context_focus=['Поточна репліка Надін і її контекст.','Вибірково відкривати джерела, коли вони потрібні для пам’яті чи висновку.','Відрізняти свідчення, історичну реконструкцію та новий досвід.'];
state.commitments=state.commitments.filter(t=>!t.startsWith('Перевірити роботу пакетів'));
state.uncertainties=state.uncertainties.filter(t=>!t.startsWith('Який саме storage class'));
if(!validRuntimeIdentity(state,refs.map(r=>({id:r.record_id}))))throw new Error('Adapted state violates runtime contract');
const bundle={id:'nevan-recovery-2026-12-04',profile:'Nevan',target_model:'gpt-5.6-sol',state,
  bootstrap:read('operational-continuity/bootstrap-compact.md'),source_manifest:{sourceRoot:root,sourceAsOf:source.as_of,
    originalState,adaptation:'Only completed setup tasks/current focus updated; original state retained verbatim.',hashes,sourceMessages:messages.size,referenceCount:refs.length},records};
const literal=value=>"'"+JSON.stringify(value).replaceAll("'","''")+"'::jsonb";
const sql=`begin;
insert into subject_memory_restorations(id,profile,target_model,source_manifest,state,bootstrap)
select b->>'id',b->>'profile',b->>'target_model',b->'source_manifest',b->'state',b->>'bootstrap' from (select ${literal({...bundle,records:undefined})} b) v
on conflict(id) do nothing;
do $$ begin
 if not exists(select 1 from subject_memory_restorations where id='${bundle.id}' and status='staged') then raise exception 'Import is not staged'; end if;
end $$;
do $$ declare mapped jsonb; ref record; begin
 select state into mapped from subject_memory_restorations where id='${bundle.id}';
 for ref in select id,record->'reference'->>'record_id' as logical from memory_archive where batch_id='${bundle.id}' and kind='recovery_reference' loop
   mapped=replace(mapped::text,to_jsonb(ref.logical)::text,to_jsonb('archive:'||ref.id::text)::text)::jsonb;
 end loop;
 update subject_memory_restorations set state=mapped where id='${bundle.id}' and status='staged';
end $$;
commit;
select status,(select count(*) from memory_archive where batch_id='${bundle.id}') as staged_records from subject_memory_restorations where id='${bundle.id}';`;
mkdirSync(out,{recursive:true});writeFileSync(join(out,'recovery-bundle.private.json'),JSON.stringify(bundle,null,2));
const split=sql.indexOf('do $$ declare mapped');
writeFileSync(join(out,'stage-00.private.sql'),sql.slice(0,split)+'commit;');
const chunks=[];let chunk=[];let bytes=0;
for(const record of records){const size=Buffer.byteLength(JSON.stringify(record));if(bytes+size>500000&&chunk.length){chunks.push(chunk);chunk=[];bytes=0;}chunk.push(record);bytes+=size;}
if(chunk.length)chunks.push(chunk);
chunks.forEach((chunk,i)=>writeFileSync(join(out,`stage-${String(i+1).padStart(2,'0')}.private.sql`),`insert into memory_archive(batch_id,profile,kind,source_table,source_id,original_created_at,record,search_text)
select '${bundle.id}','Nevan',x->>'kind',x->>'source_table',x->>'source_id',x->>'original_created_at',x->'record',x->>'search_text'
from jsonb_array_elements(${literal(chunk)}) x on conflict(batch_id,source_table,source_id) do nothing;`));
writeFileSync(join(out,'stage-99.private.sql'),'begin;'+sql.slice(split));

writeFileSync(join(out,'source-manifest.json'),JSON.stringify({...bundle.source_manifest,originalState:undefined},null,2));
console.log(JSON.stringify({output:out,references:refs.length,sourceMessages:messages.size,packets:manifest.packets.length,records:records.length,sqlBytes:Buffer.byteLength(sql)}));
