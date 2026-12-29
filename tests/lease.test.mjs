import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {initStore,execute} from '../src/store.mjs';
import {LEASE_MS} from '../src/lease.mjs';
const A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', C='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
function fixture(path=':memory:',t=1000){
 const db=new DatabaseSync(path);
 const sql={exec(q,...args){const stmt=db.prepare(q);if(q.startsWith('SELECT'))return {toArray:()=>stmt.all(...args)};stmt.run(...args);return {toArray:()=>[]};}};
 const storage={sql,transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}};
 initStore(sql);
 return {call:(n,a,b={})=>execute(storage,n,a,b,()=>t),tick:ms=>{t+=ms;},close:()=>db.close(),db};
}
function use(fn){const f=fixture();try{return fn(f);}finally{f.close();}}
test('Termux cannot bootstrap a blank coordinator',()=>use(f=>{
 assert.equal(f.call('termux','acquire',{instance:B}).body.error,'PRIMARY_NOT_INITIALIZED');
 assert.equal(f.call('oracle','status').body.owner,null);
}));
test('Oracle grants first lease and repeated acquire cannot extend it',()=>use(f=>{
 const r=f.call('oracle','acquire',{instance:A});assert.equal(r.body.epoch,1);
 f.tick(1000);assert.equal(f.call('oracle','acquire',{instance:A}).body.expiresAt,r.body.expiresAt);
}));
test('two processes on the same or different hosts cannot preempt a live lease',()=>use(f=>{
 f.call('oracle','acquire',{instance:A});
 for(const [node,instance] of [['oracle',C],['termux',B]])assert.equal(f.call(node,'acquire',{instance}).body.error,'LEASE_HELD');
}));
test('heartbeat prolongs only an owned lease',()=>use(f=>{
 const r=f.call('oracle','acquire',{instance:A});f.tick(30000);
 assert.equal(f.call('termux','renew',{instance:A,epoch:1}).status,409);
 assert.equal(f.call('oracle','renew',{instance:A,epoch:1}).body.expiresAt,r.body.expiresAt+30000);
}));
test('expiry permits takeover exactly at boundary',()=>use(f=>{
 f.call('oracle','acquire',{instance:A});f.tick(LEASE_MS-1);
 assert.equal(f.call('termux','acquire',{instance:B}).status,409);f.tick(1);
 const r=f.call('termux','acquire',{instance:B});assert.equal(r.body.epoch,2);
 assert.equal(f.call('oracle','acquire',{instance:C}).status,409);
}));
test('expired lease cannot be revived through delayed renewal',()=>use(f=>{
 f.call('oracle','acquire',{instance:A});f.tick(LEASE_MS);
 assert.equal(f.call('oracle','renew',{instance:A,epoch:1}).body.error,'LEASE_NOT_OWNED');
}));
test('delayed renewal and release do not affect new owner',()=>use(f=>{
 f.call('oracle','acquire',{instance:A});f.tick(LEASE_MS);
 f.call('termux','acquire',{instance:B});
 for(const op of ['renew','release'])assert.equal(f.call('oracle',op,{instance:A,epoch:1}).status,409);
 assert.equal(f.call('oracle','status').body.owner,'termux');
}));
test('graceful release permits a new acquisition and increments epoch',()=>use(f=>{
 f.call('oracle','acquire',{instance:A});f.tick(LEASE_MS);
 f.call('termux','acquire',{instance:B});
 assert.equal(f.call('termux','release',{instance:B,epoch:2}).body.released,true);
 const r=f.call('oracle','acquire',{instance:C});
 assert.equal(r.body.epoch,3);assert.equal(r.body.owner,'oracle');
}));
test('status does not expose instance or mutate the record',()=>use(f=>{
 f.call('oracle','acquire',{instance:A});const old=f.db.prepare('SELECT * FROM lease').get();
 const r=f.call('termux','status');assert.equal(r.body.owner,'oracle');assert.equal(Object.hasOwn(r.body,'instance'),false);
 assert.deepEqual(f.db.prepare('SELECT * FROM lease').get(),old);
}));
test('reject caller time, invalid IDs and epochs',()=>use(f=>{
 for(const input of [{instance:A,now:0},{instance:'fake'},{instance:A,epoch:1}])assert.equal(f.call('oracle','acquire',input).status,400);
 f.call('oracle','acquire',{instance:A});assert.equal(f.call('oracle','renew',{instance:A,epoch:0}).status,400);
}));
test('backwards coordinator clock fails closed',()=>use(f=>{
 f.call('oracle','acquire',{instance:A});f.tick(-1);
 assert.equal(f.call('termux','status').body.error,'CLOCK_UNCERTAIN');
 assert.equal(f.call('oracle','renew',{instance:A,epoch:1}).status,503);
}));
test('SQLite state survives reopening storage',()=>{
 const dir=mkdtempSync(join(tmpdir(),'dc-sentinel-')),path=join(dir,'lease.sqlite');
 try{let f=fixture(path);f.call('oracle','acquire',{instance:A});f.close();
 f=fixture(path,1001);assert.equal(f.call('termux','acquire',{instance:B}).status,409);
 f.tick(LEASE_MS);assert.equal(f.call('termux','acquire',{instance:B}).body.epoch,2);f.close();}
 finally{rmSync(dir,{recursive:true,force:true});}
});
test('consecutive contenders after expiry produce a single grant',()=>use(f=>{
 f.call('oracle','acquire',{instance:A});f.tick(LEASE_MS);
 const r=[f.call('termux','acquire',{instance:B}),f.call('oracle','acquire',{instance:C})];
 assert.equal(r.filter(x=>x.body.granted).length,1);
}));
