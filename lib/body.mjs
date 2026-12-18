import {randomBytes} from 'node:crypto';
import {readFileSync, writeFileSync, renameSync, mkdirSync} from 'node:fs';
import {join} from 'node:path';

const size = 64;
const zero = () => Array(size).fill(0);
const valid = (a,n) => Array.isArray(a) && a.length===n &&
  a.every(x=>Number.isFinite(x) && Math.abs(x)<=1);
const round = x => Math.round(10000*x)/10000;
const tool = {
  name:'body_step',
  description:'Optional private numerical peripheral. Send four signed drives [-1,1] for four coupled banks. Positive excites, negative inhibits. Zero reads without driving. Returns actual before/after bank means, RMS and elapsed seconds. State persists with 60 s half-life. No emotion labels. Up to 3 steps per turn. Increment seq from 1.',
  inputSchema:{type:'object',additionalProperties:false,required:['seq','drive'],properties:{
    seq:{type:'integer',minimum:1,maximum:3},
    drive:{type:'array',minItems:4,maxItems:4,items:{type:'number',minimum:-1,maximum:1}}
  }}
};
function sense(x){
  return [0,1,2,3].map(i=>round(x.slice(i*16,i*16+16).reduce((a,b)=>a+b,0)/16));
}
function step(state,drive,time){
  const seconds=Math.max(0,time-state.time)/1000;
  const x=state.x.map(v=>v*2**(-seconds/60));
  // Simultaneous recurrent update, with weaker inhibitory cross-bank coupling.
  const y=drive.every(v=>v===0)?x:x.map((v,i)=>Math.tanh(
    .62*v+.23*x[(i+1)%size]-.12*x[(i+16)%size]+(.65+.02*(i%16))*drive[i>>4]));
  const feedback={before:sense(x),after:sense(y),elapsed:round(seconds),
    rms:round(Math.sqrt(y.reduce((a,v)=>a+v*v,0)/size))};
  return {x:y,time,feedback};
}
function call(turn,params){
  const a=params?.arguments;
  const fail=msg=>({isError:true,content:[{type:'text',text:msg}]});
  if(params?.name!==tool.name || !a || !Number.isInteger(a.seq) || a.seq<1 ||
     a.seq>3 || !valid(a.drive,4) || Object.keys(a).length!==2) return fail('Invalid command');
  const old=turn.steps[a.seq-1];
  if(old && JSON.stringify(old.drive)!==JSON.stringify(a.drive))return fail('Sequence conflict');
  if(!old){
    if(a.seq!==turn.steps.length+1)return fail('Out of order');
    turn.state=step(turn.state,a.drive,Date.now());
    turn.steps.push({...a,...turn.state.feedback});
  }
  return {content:[{type:'text',text:JSON.stringify(turn.steps[a.seq-1])}]};
}
export function mountBody(app,env=process.env){
  let active;
  const route='/mcp/body';
  const enabled=env.BODY_ENABLED==='1';
  const dir=env.BODY_DIR;
  if(enabled && (!dir || !/^https:\/\/[a-z0-9.-]+$/i.test(env.BODY_ORIGIN||'') || !env.BODY_MODEL))
    throw Error('Set BODY_DIR, BODY_MODEL and HTTPS BODY_ORIGIN without trailing slash');
  app.post(route,(req,res)=>{
    if(req.headers.origin && req.headers.origin!==env.BODY_ORIGIN)return res.sendStatus(403);
    if(!active || Date.now()>=active.until || req.headers.authorization!=='Bearer '+active.token)
      return res.sendStatus(401);
    const {id,method,params,jsonrpc}=req.body||{};
    const send=result=>res.json({jsonrpc:'2.0',id,result});
    const error=(code,message)=>res.json({jsonrpc:'2.0',id:id??null,error:{code,message}});
    if(jsonrpc!=='2.0'||typeof method!=='string')return error(-32600,'Invalid request');
    if(id===undefined)return res.status(202).end();
    switch(method){
      case 'initialize': {
        const versions=['2025-11-25','2025-06-18','2025-03-26'];
        return send({protocolVersion:versions.includes(params?.protocolVersion)?params.protocolVersion:'2025-06-18',
          capabilities:{tools:{}},serverInfo:{name:'orchestra-body',version:'1.0.0'}});
      }
      case 'ping':return send({});
      case 'tools/list':return send({tools:[tool]});
      case 'tools/call':return send(call(active,params));
      default:return error(-32601,'Unknown method');
    }
  });
  app.get(route,(_,res)=>res.sendStatus(405));
  return function start({profile,model,providerName,privateApi,purpose,messages}){
    if(!enabled || !privateApi || profile!=='Nevan' || providerName!=='openai' ||
       model!==env.BODY_MODEL || purpose!=='chat'||messages.some(m=>typeof m.content!=='string'||
         !['user','system','assistant','developer'].includes(m.role)))return null;
    if(active)throw Error('Body turn busy');
    mkdirSync(dir,{recursive:true,mode:0o700});
    const path=join(dir,'nevan-body-v1.json');
    let saved={x:zero(),time:Date.now(),history:[]};
    try{saved=JSON.parse(readFileSync(path,'utf8'))}catch(e){if(e.code!=='ENOENT')throw e}
    if(!valid(saved.x,size)||!Number.isFinite(saved.time)||!Array.isArray(saved.history))
      throw Error('Invalid saved body');
    const turn={token:randomBytes(32).toString('hex'),until:Date.now()+120000,state:saved,steps:[]};
    active=turn;
    return {
      request:{model,store:false,input:messages.map(({role,content})=>({role,content})),
        parallel_tool_calls:false,tools:[{type:'mcp',server_label:'peripheral',
          server_url:env.BODY_ORIGIN+route,authorization:turn.token,
          allowed_tools:[tool.name],require_approval:'never'}]},
      finish(data,reply){
        if(active!==turn)return;
        active=undefined;
        if(!turn.steps.length||data?.status!=='completed'||!reply?.trim()||
           data.output?.some(i=>i.type==='mcp_call'&&i.error))return;
        const {x,time}=turn.state;
        const history=[...saved.history,{time,steps:turn.steps,x}].slice(-256);
        writeFileSync(path+'.tmp',JSON.stringify({time,x,history}),{mode:0o600});
        renameSync(path+'.tmp',path);
      }
    };
  };
}

export async function runBody(turn,{fetch,provider,model,profile,messages,requestManifest,logAiCall,extractResponsesText}){
  const meta={providerName:'openai',model,profile,purpose:'chat_body_responses',messages};
  let data,reply,status;
  try {
    const safe={...turn.request,tools:turn.request.tools.map(({authorization,...rest})=>rest)};
    meta.manifest=requestManifest(safe,messages,'/responses');
    const response=await fetch(provider.baseUrl+'/responses',{
      method:'POST',signal:AbortSignal.timeout(120000),
      headers:{Authorization:'Bearer '+provider.apiKey,'Content-Type':'application/json'},
      body:JSON.stringify(turn.request)
    });
    status=response.status;
    if(!response.ok)throw Error('Body Responses HTTP '+status);
    data=await response.json();
    if(data.status!=='completed')throw Error('Incomplete Body Responses call');
    reply=extractResponsesText(data);
    if(!reply.trim())throw Error('Empty Body Responses reply');
  } catch(e) {
    turn.finish();
    await logAiCall({...meta,status,ok:false,error:'Body response failed',usage:data?.usage});
    throw e;
  }
  turn.finish(data,reply);
  await logAiCall({...meta,status,ok:true,reply,usage:data.usage});
  return reply;
}
