import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveEpisode,command,stripEpisodeTags,enabled,recall} from './nevan-recall.js';
test('private Nevan only',()=>{
  for(const [p,s,m,ok] of [['Nevan','private','live',true],['Reon','private','live',false],['Nevan','group','live',false],['Nevan','private','off',false]]) assert.equal(enabled({profile:p},s,'telegram',m),ok);
  assert.equal(command('<<episode_read:e:23;delete>>'),null);
  assert.equal(stripEpisodeTags('ok<<episode_find:phrase>>'),'ok');
});
test('no extra calls for ordinary chats',async()=>{
  assert.equal(await resolveEpisode({reply:'ok'}),'ok');
});
test('shortlist then original with states',async()=>{
  let calls=0;
  const db={rpc:async(n,p)=>({data:p.p_query?[{ref:'e:3'},{ref:'a:1'}]:{episode:'abc',linked:['state']}})};
  const out=await resolveEpisode({db,reply:'<<episode_find:слово>>',messages:[{role:'user',content:'question'}],complete:async m=>{
    assert.equal(m.at(-1).content,'question');
    if(!calls++)return '<<episode_read:a:1>>';
    assert.match(m.at(-2).content,/state/);
    return 'answer';
  }});
  assert.equal(out,'answer');assert.equal(calls,2);
});
test('one match auto opens; long Unicode body is losslessly paged',async()=>{
  const data={episode:'🖤'.repeat(25000),linked:[1]};
  const db={rpc:async(n,p)=>({data:p.p_query?[{ref:'a:9'}]:data})};
  const a=await recall(db,{query:'слово'});
  const b=await recall(db,command('<<episode_read:'+a.next+'>>'));
  assert.deepEqual(JSON.parse(a.part+b.part),data);
});
test('stop after two requests and handle unavailable RPC',async()=>{
  let n=0;
  for(const error of [false,true]) {
    const db={rpc:async()=>{n++;return {data:[],error}}};
    const tag='<<episode_find:test>>';
    assert.doesNotMatch(await resolveEpisode({db,reply:tag,messages:[],complete:async()=>tag}),/episode_find/);
  }
  assert.equal(n,3);
});
