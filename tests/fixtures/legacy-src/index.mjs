import {DurableObject} from 'cloudflare:workers';
import {initStore,execute} from './store.mjs';
import {route} from './http.mjs';
export class SentinelLease extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);
    ctx.blockConcurrencyWhile(async()=>{initStore(ctx.storage.sql);});
  }
  command(node,action,input){return execute(this.ctx.storage,node,action,input);}
}
export default {fetch(request,env){return route(request,env);}};
