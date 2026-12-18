import {mountBody,runBody} from './lib/body.mjs';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
const dir=mkdtempSync(join(tmpdir(),'orchestra-'));
const env={BODY_ENABLED:'1',BODY_MODEL:'test',BODY_DIR:dir,BODY_ORIGIN:'https://example.org'};
const config={model:'test',purpose:'chat',privateApi:true,profile:'Nevan',providerName:'openai',messages:[{role:'user',content:'hello'}]};
let handle;
const app={post(path,fn){assert.equal(path,'/mcp/body');handle=fn},get(){}};
const server=createServer(async(req,res)=>{
 let body='';for await(const chunk of req)body+=chunk;
 req.body=JSON.parse(body);
 res.sendStatus=n=>{res.statusCode=n;res.end()};
 res.json=o=>res.end(JSON.stringify(o));
 res.status=n=>{res.statusCode=n;return res};
 handle(req,res);
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
let token;
const rpc=async(method,params={})=>{
 const r=await fetch('http://127.0.0.1:'+server.address().port+'/mcp/body',{
 method:'POST',headers:{authorization:'Bearer '+token},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
 return r.ok?(await r.json()).result:r.status;
};
const pulse=(seq,drive)=>rpc('tools/call',{name:'body_step',arguments:{seq,drive}});
try{
 assert.equal(mountBody(app,{})(config),null);
 const begin=mountBody(app,env);
 assert.equal(begin({...config,privateApi:false}),null);
 assert.equal(begin({...config,profile:'Miro'}),null);
 const turn=begin(config);
 assert.equal(await rpc('ping'),401);
 let calls=0;
 const reply=await runBody(turn,{...config,provider:{baseUrl:'https://api.openai.com/v1',apiKey:'fake'},
 requestManifest:s=>{assert.ok(!s.tools[0].authorization)},logAiCall:async()=>{},
 extractResponsesText:r=>r.output[0].content[0].text,
 fetch:async(url,options)=>{
 calls++;
 assert.ok(url.endsWith('/responses'));
 token=JSON.parse(options.body).tools[0].authorization;
 assert.ok((await rpc('initialize')).capabilities.tools);
 assert.equal((await rpc('tools/list')).tools[0].name,'body_step');
 assert.ok((await pulse(1,[2,0,0,0])).isError);
 const p=await pulse(1,[1,-1,0,0]);
 assert.deepEqual(p,await pulse(1,[1,-1,0,0]));
 assert.ok((await pulse(1,[0,0,0,0])).isError);
 const q=await pulse(2,[0,0,0,0]);
 assert.ok(JSON.parse(q.content[0].text).after[0]>.4);
 return Response.json({status:'completed',output:[{type:'message',content:[{text:'ok'}]}]});
 }});
 assert.equal(reply,'ok');assert.equal(calls,1);
 assert.equal(await rpc('ping'),401);
 const read=()=>JSON.parse(readFileSync(join(dir,'nevan-body-v1.json')));
 assert.equal(read().history[0].steps.length,2);
 const next=mountBody(app,env)(config);
 token=next.request.tools[0].authorization;
 assert.ok(JSON.parse((await pulse(1,[0,0,0,0])).content[0].text).before[0]>.4);
 next.finish({status:'failed'},'');
 assert.equal(read().history.length,1);
 console.log('PASS local HTTP / MCP / mocked Responses / isolation / replay / restart / rollback');
}finally{server.close();rmSync(dir,{recursive:true,force:true})}
