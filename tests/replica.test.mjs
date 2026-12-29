import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {initStore,execute} from '../src/store.mjs';
import {LEASE_MS} from '../src/lease.mjs';
import {MAX_SEQ,MAX_BYTES,MAX_STREAMS} from '../src/replica.mjs';
const A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',C='cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const h=n=>n.toString(16).padStart(64,'0'),s=n=>n.toString(16).padStart(32,'0');
function fixture(path=':memory:',time=1000,{legacy=false}={}){
 const db=new DatabaseSync(path);
 if(legacy){
  db.exec(`CREATE TABLE lease(id INTEGER PRIMARY KEY CHECK(id=1),node TEXT,instance TEXT,epoch INTEGER NOT NULL,expiresAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL);
    INSERT INTO lease VALUES(1,'oracle','${A}',7,130000,1000)`);
 }
 let fault=null;
 const sql={exec(q,...args){
   if(fault&&q.includes(fault))throw Error('simulated SQL failure');
   const stmt=db.prepare(q);
   if(q.startsWith('SELECT'))return {toArray:()=>stmt.all(...args)};
   stmt.run(...args);return {toArray:()=>[]};
 }};
 const storage={sql,transactionSync(fn){db.exec('BEGIN IMMEDIATE');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}};
 initStore(sql);
 return {db,close:()=>db.close(),tick:x=>{time+=x;},fault:x=>{fault=x;},
   call:(node,action,input={},enabled=true)=>execute(storage,node,action,input,()=>time,{enabled})};
}
const use=fn=>{const f=fixture();try{return fn(f);}finally{f.close();}};
function base(over={}){return {instance:A,epoch:1,generation:1,stream:s(1),seq:0,id:h(1),parent:null,expectedHead:null,bytes:100,...over};}
function next(x,over={}){return {...x,seq:x.seq+1,id:h(x.seq+2),parent:x.id,expectedHead:x.id,...over};}
const start=f=>{assert.equal(f.call('oracle','acquire',{instance:A}).status,200);};
const commit=(f,x,node='oracle',enabled=true)=>f.call(node,'replica-commit',x,enabled);
const status=f=>f.call('termux','replica-status').body;
const want=(r,code)=>{assert.equal(r.body.error,code,JSON.stringify(r.body));return r;};
test('additive upgrade preserves original lease record and epoch',()=>{
 const f=fixture(':memory:',1001,{legacy:true});
 try{assert.equal(f.call('oracle','status').body.epoch,7);assert.equal(status(f).head,null);
   assert.equal(f.call('termux','acquire',{instance:B}).body.error,'LEASE_HELD');
   assert.equal(f.db.prepare('SELECT instance FROM lease').get().instance,A);
 }finally{f.close();}
});
test('new commit API disabled by default, status reports metadata-only',()=>use(f=>{
 start(f);want(commit(f,base(),'oracle',false),'REPLICA_DISABLED');
 assert.equal(f.call('oracle','replica-status',{},false).body.commitsEnabled,false);
 assert.equal(status(f).storageVerified,false);assert.equal(status(f).head,null);
}));
test('both authenticated hosts may read while only live owner may publish',()=>use(f=>{
 want(commit(f,base()),'LEASE_NOT_OWNED');start(f);
 want(commit(f,base(),'termux'),'LEASE_NOT_OWNED');
 want(commit(f,base({instance:C})),'LEASE_NOT_OWNED');
 want(commit(f,base({epoch:2})),'LEASE_NOT_OWNED');
 assert.equal(commit(f,base()).status,200);
 assert.equal(status(f).head.id,h(1));assert.equal(status(f).storageVerified,false);
}));
test('strict fields, hashes, sizes, no client clock or arbitrary key',()=>use(f=>{
 start(f);
 for(const x of [base({now:0}),base({id:'../secrets'}),base({bytes:MAX_BYTES+1}),base({bytes:0}),base({seq:49}),base({instance:'fake'}),base({stream:'abc'}),base({id:null}),base({epoch:0}),base({bytes:1.5}),base({generation:0})])want(commit(f,x),'INVALID_FIELDS');
 assert.equal(status(f).head,null);
}));
test('first publication requires generation 1, sequence zero and no parent or head',()=>use(f=>{
 start(f);want(commit(f,base({generation:2})),'BASE_ORDER');
 want(commit(f,base({parent:h(9)})),'BASE_ORDER');
 want(commit(f,base({expectedHead:h(9)})),'HEAD_CHANGED');
 want(commit(f,next(base(),{expectedHead:null})),'CHAIN_ORDER');
 assert.equal(commit(f,base()).status,200);
}));
test('exact retry idempotent, altered metadata of same ID rejected',()=>use(f=>{
 start(f);const b=base();assert.equal(commit(f,b).body.duplicate,false);
 f.tick(1000);assert.equal(commit(f,b).body.duplicate,true);
 assert.equal(f.db.prepare('SELECT count(*) AS n FROM replica_frames').get().n,1);
 want(commit(f,{...b,bytes:101}),'FRAME_CONFLICT');
 assert.equal(status(f).head.committedAt,1000);
}));
test('two contenders extending same current head cannot both commit',()=>use(f=>{
 start(f);const b=base();commit(f,b);const x=next(b),y=next(b,{id:h(99)});
 assert.equal(commit(f,x).status,200);want(commit(f,y),'HEAD_CHANGED');
 assert.equal(status(f).head.id,x.id);
}));
test('gap, wrong parent, wrong stream or wrong generation rejected',()=>use(f=>{
 start(f);const b=base();commit(f,b);
 for(const x of [next(b,{seq:2}),next(b,{parent:h(3)}),next(b,{stream:s(5)}),next(b,{generation:3})])want(commit(f,x),'CHAIN_ORDER');
 assert.equal(status(f).head.id,b.id);
}));
test('expired lease, exact boundary, and old retries cannot confirm',()=>use(f=>{
 start(f);const b=base();commit(f,b);f.tick(LEASE_MS);
 want(commit(f,b),'LEASE_NOT_OWNED');want(commit(f,next(b)),'LEASE_NOT_OWNED');
 assert.equal(f.call('termux','acquire',{instance:B}).body.epoch,2);
 want(commit(f,next(b)),'LEASE_NOT_OWNED');assert.equal(status(f).head.id,b.id);
}));
test('epoch transfer must create a fresh base extending the prior head CAS',()=>use(f=>{
 start(f);const b=base();commit(f,b);f.tick(LEASE_MS);
 f.call('termux','acquire',{instance:B});
 want(commit(f,next(b,{instance:B,epoch:2}),'termux'),'CHAIN_ORDER');
 const replacement=base({instance:B,epoch:2,generation:2,stream:s(2),id:h(100),expectedHead:b.id});
 assert.equal(commit(f,replacement,'termux').status,200);
 assert.equal(status(f).previousHead.id,b.id);
 want(commit(f,b),'LEASE_NOT_OWNED');
}));
test('release immediately prevents writes and head remains available to standby',()=>use(f=>{
 start(f);const b=base();commit(f,b);
 f.call('oracle','release',{instance:A,epoch:1});
 want(commit(f,next(b)),'LEASE_NOT_OWNED');
 assert.equal(status(f).head.id,b.id);
 assert.equal(f.call('termux','replica-manifest',{headId:b.id}).body.frames.length,1);
}));
test('rotation supports two manifests with explicit previous selection; denies reused streams and IDs',()=>use(f=>{
 start(f);const b=base();commit(f,b);
 const r2=base({generation:2,stream:s(2),id:h(10),expectedHead:b.id});commit(f,r2);
 const r3=base({generation:3,stream:s(3),id:h(20),expectedHead:r2.id});commit(f,r3);
 assert.equal(status(f).previousHead.id,r2.id);
 want(f.call('termux','replica-manifest',{headId:b.id}),'HEAD_CHANGED');
 assert.equal(f.call('termux','replica-manifest',{headId:r2.id}).body.current,false);
 want(commit(f,base({generation:4,stream:s(1),id:h(30),expectedHead:r3.id})),'STREAM_REUSED');
 want(commit(f,base({generation:4,stream:s(4),id:b.id,expectedHead:r3.id})),'FRAME_REUSED');
}));
test('manifest pins full chain and rejects stale head from same generation',()=>use(f=>{
 start(f);const b=base();commit(f,b);const n=next(b);commit(f,n);
 want(f.call('termux','replica-manifest',{headId:b.id}),'HEAD_CHANGED');
 const m=f.call('termux','replica-manifest',{headId:n.id}).body;
 assert.equal(m.current,true);assert.deepEqual(m.frames.map(x=>x.id),[b.id,n.id]);
 assert.equal(m.storageVerified,false);assert.equal(Object.hasOwn(m.head,'instance'),false);
}));
test('clock regression after publication is rejected by lease and replica APIs',()=>use(f=>{
 start(f);f.tick(10);commit(f,base());f.tick(-1);
 want(f.call('oracle','status'),'CLOCK_UNCERTAIN');
 want(f.call('termux','replica-status'),'CLOCK_UNCERTAIN');
 want(commit(f,next(base())),'CLOCK_UNCERTAIN');
}));
test('publishing does not extend lease',()=>use(f=>{
 start(f);const old=f.db.prepare('SELECT expiresAt FROM lease').get().expiresAt;
 f.tick(500);commit(f,base());assert.equal(f.db.prepare('SELECT expiresAt FROM lease').get().expiresAt,old);
}));
test('atomic rollback preserves old head and no partial stream/ID registration',()=>use(f=>{
 start(f);commit(f,base());const b=base({generation:2,stream:s(2),id:h(8),expectedHead:h(1)});
 f.fault('UPDATE lease SET updatedAt');assert.throws(()=>commit(f,b),/simulated SQL failure/);f.fault(null);
 assert.equal(status(f).head.id,h(1));assert.equal(f.db.prepare('SELECT count(*) AS n FROM replica_streams').get().n,1);
 assert.equal(f.db.prepare('SELECT count(*) AS n FROM replica_seen_ids').get().n,1);
 assert.equal(commit(f,b).status,200);
}));
test('manifest persists after SQLite reopen and initialization is idempotent',()=>{
 const dir=mkdtempSync(join(tmpdir(),'sentinel4d1-')),p=join(dir,'test.sqlite');
 let f=fixture(p);
 try{start(f);commit(f,base());commit(f,next(base()));f.close();f=fixture(p,1002);assert.equal(status(f).head.seq,1);
   assert.equal(f.call('termux','replica-manifest',{headId:h(2)}).body.frames.length,2);
 }finally{f.close();rmSync(dir,{recursive:true,force:true});}
});
test('chain size bounded and fresh base permits continuation',()=>use(f=>{
 start(f);let x=base();commit(f,x);
 for(let i=1;i<=MAX_SEQ;i++){x=next(x);assert.equal(commit(f,x).status,200);}
 want(commit(f,next(x)),'INVALID_FIELDS');
 assert.equal(f.call('termux','replica-manifest',{headId:x.id}).body.frames.length,49);
 assert.equal(commit(f,base({generation:2,stream:s(2),id:h(100),expectedHead:x.id})).status,200);
}));
test('history cap fails closed rather than reusing prior IDs',()=>use(f=>{
 start(f);const x=base();
 // Synthetic end-of-history fixture without thousands of redundant transactions.
 f.db.prepare('INSERT INTO replica_frames VALUES(?,?,?,?,?,?,?,?,?)').run(MAX_STREAMS,0,s(1),1,h(1),null,null,100,1000);
 want(commit(f,{...x,generation:MAX_STREAMS+1,stream:s(2),id:h(2),expectedHead:h(1)}),'HISTORY_LIMIT');
}));
