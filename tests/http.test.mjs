import test from 'node:test';
import assert from 'node:assert/strict';
import {timingSafeEqual} from 'node:crypto';
import {route,verifyToken} from '../src/http.mjs';
const O='a'.repeat(64),T='b'.repeat(64);
const auth=(a,b)=>verifyToken(a,b,(x,y)=>timingSafeEqual(Buffer.from(x),Buffer.from(y)));
function env(){
 let calls=[];
 return {ORACLE_TOKEN:O,TERMUX_TOKEN:T,calls,SENTINEL:{getByName(name){
  assert.equal(name,'disconnection-v1');
  return {command(node,action,input){calls.push({node,action,input});return {status:200,body:{ok:true}};}};
 }}};
}
function request({node='oracle',token=O,path='/v1/status',method='POST',body='{}',type='application/json'}={}){
 return new Request('https://sentinel.invalid'+path,{method,headers:{authorization:'Bearer '+token,'x-sentinel-node':node,'content-type':type},...method==='POST'?{body}:{}});
}
test('authenticated oracle and termux route to identical coordination object',async()=>{
 const e=env();for(const [node,token] of [['oracle',O],['termux',T]]){
  const r=await route(request({node,token}),e,auth);assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');
 }
 assert.deepEqual(e.calls.map(c=>c.node),['oracle','termux']);
});
test('wrong or cross-host credentials never reach storage',async()=>{
 const e=env();for(const [node,token] of [['oracle',T],['termux',O],['stranger',O],['oracle','invalid']]){
  assert.equal((await route(request({node,token}),e,auth)).status,401);
 }assert.equal(e.calls.length,0);
});
test('unconfigured credentials fail closed',async()=>{
 const e=env();delete e.ORACLE_TOKEN;
 assert.equal((await route(request(),e,auth)).status,503);assert.equal(e.calls.length,0);
});
test('unknown paths, wrong method and query string rejected',async()=>{
 const e=env();for(const r of [request({path:'/wrong'}),request({path:'/v1/status?x=1'}),request({method:'GET'})])assert.ok([404,405].includes((await route(r,e,auth)).status));
 assert.equal(e.calls.length,0);
});
test('oversized or malformed request rejected without reaching coordinator',async()=>{
 const e=env();const bodies=[['{',400],['"'+('x'.repeat(1100))+'"',413],['',400]];
 for(const [body,status] of bodies)assert.equal((await route(request({body}),e,auth)).status,status);
 assert.equal(e.calls.length,0);
});
test('non-JSON content rejected',async()=>{
 const e=env();assert.equal((await route(request({type:'text/plain'}),e,auth)).status,415);assert.equal(e.calls.length,0);
});
test('coordinator failure returns safe 503, never grants',async()=>{
 const e=env();e.SENTINEL.getByName=()=>{throw Error('sensitive internal error');};
 const r=await route(request(),e,auth);assert.equal(r.status,503);assert.deepEqual(await r.json(),{ok:false,error:'COORDINATOR_UNAVAILABLE'});
});

test('duplicated secrets make the deployment unavailable',async()=>{
 const e=env();e.TERMUX_TOKEN=O;
 assert.equal((await route(request(),e,auth)).status,503);assert.equal(e.calls.length,0);
});
test('replica endpoints use same coordination identity and bearer separation',async()=>{
 const e=env();
 for(const action of ['replica-status','replica-manifest','replica-commit']){
   const path='/v1/'+action;
   assert.equal((await route(request({path,node:'termux',token:O}),e,auth)).status,401);
   assert.equal((await route(request({path,node:'termux',token:T}),e,auth)).status,200);
 }
 assert.deepEqual(e.calls.map(c=>c.action),['replica-status','replica-manifest','replica-commit']);
});
test('replica endpoints reject oversized, queried or invalid method before RPC',async()=>{
 const e=env();
 for(const [r,c] of [[request({path:'/v1/replica-commit',body:'"'+('x'.repeat(1200))+'"'}),413],
   [request({path:'/v1/replica-status?a=1'}),404],[request({path:'/v1/replica-manifest',method:'GET'}),405]]){
   assert.equal((await route(r,e,auth)).status,c);
 }
 assert.equal(e.calls.length,0);
});
