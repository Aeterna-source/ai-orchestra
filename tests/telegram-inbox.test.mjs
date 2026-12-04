import test from 'node:test';
import assert from 'node:assert/strict';
import { receiveUpdate, drainUpdates, createInboxWorker } from '../lib/telegram-inbox.js';
test('receipt uses stable bot/update identity and never overwrites duplicates', async () => {
  let row, options;
  const db={from:()=>({upsert:async(r,o)=>{row=r;options=o;return {};}})};
  assert.equal(await receiveUpdate(db,'a',{update_id:42,message:{text:'x'}}),true);
  assert.equal(row.update_id,42);assert.equal(row.bot_key,'a');
  assert.equal(options.ignoreDuplicates,true);assert.equal(options.onConflict,'bot_key,update_id');
  assert.equal(await receiveUpdate({from(){throw Error('unexpected')}},'a',{}),false);
});
test('storage failure prevents acknowledging receipt', async () => {
  await assert.rejects(receiveUpdate({from:()=>({upsert:async()=>({error:true})})},'a',{update_id:42}));
});
test('worker marks processing exceptions failed instead of replaying them', async () => {
  const outputs=[{}, {data:[{bot_key:'a',update_id:42,payload:{}}]}, {data:[{update_id:42}]}, {}];
  const writes=[];
  const db={from:()=>({update(row){writes.push(row);return this},select(){return this},in(){return this},eq(){return this},lt(){return this},order(){return this},limit(){return this},then(resolve,reject){return Promise.resolve(outputs.shift()).then(resolve,reject)}})};
  let runs=0;
  await drainUpdates(db,new Map([['a',{}]]),async()=>{runs++;throw Error('failed')});
  assert.equal(runs,1);assert.equal(writes.at(-1).status,'failed');
});

function receiptDb(rows) {
  return {from(){
    const predicates=[];let patch,limit=Infinity;
    return {
      update(value){patch=value;return this},select(){return this},
      in(key,values){predicates.push(row=>values.includes(row[key]));return this},
      eq(key,value){predicates.push(row=>row[key]===value);return this},
      lt(key,value){predicates.push(row=>row[key]<value);return this},
      order(){return this},limit(value){limit=value;return this},
      then(resolve,reject){
        const matched=rows.filter(row=>predicates.every(p=>p(row))).slice(0,limit);
        if(patch) matched.forEach(row=>Object.assign(row,patch));
        return Promise.resolve({data:matched.map(row=>({...row}))}).then(resolve,reject);
      }
    };
  }};
}
const receipt=(bot_key,update_id)=>({bot_key,update_id,payload:{update_id},status:'queued',updated_at:new Date().toISOString()});

test('new bot proceeds during a slow bot turn, while the slow bot remains sequential',async()=>{
  const rows=[receipt('spud',1)],db=receiptDb(rows),started=[];
  let release,entered;const holding=new Promise(r=>release=r),begun=new Promise(r=>entered=r);
  const errors=[];
  const processInbox=createInboxWorker(db,new Map([['spud',{key:'spud'}],['nevan',{key:'nevan'}]]),async(bot,update)=>{
    started.push([bot.key,update.update_id]);
    if(bot.key==='spud' && update.update_id===1){entered();await holding;}
  },e=>errors.push(e));
  const first=processInbox('spud');await begun;
  rows.push(receipt('spud',2),receipt('nevan',3));
  await processInbox();
  assert.deepEqual(started,[['spud',1],['nevan',3]]);
  assert.equal(rows[1].status,'queued');assert.equal(rows[2].status,'completed');
  release();await first;
  assert.deepEqual(started,[['spud',1],['nevan',3],['spud',2]]);
  assert.ok(rows.every(row=>row.status==='completed'));assert.deepEqual(errors,[]);
});

test('another bot backlog cannot fill the page before the requested bot is selected',async()=>{
  const rows=Array.from({length:60},(_,i)=>receipt('spud',i));rows.push(receipt('nevan',100));
  const seen=[];
  await drainUpdates(receiptDb(rows),new Map([['nevan',{}]]),async(_,update)=>seen.push(update.update_id));
  assert.deepEqual(seen,[100]);assert.ok(rows.slice(0,60).every(row=>row.status==='queued'));
});
