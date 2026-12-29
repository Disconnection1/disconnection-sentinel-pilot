import {DurableObject} from 'cloudflare:workers';
import {initPilot,executePilot} from './pilot-store.mjs';
import {pilotRoute} from './pilot-http.mjs';
import {pilotEnabled} from './pilot-policy.mjs';
const disabled=()=>({status:503,body:{ok:false,error:'PILOT_DISABLED'}});
// Intentionally different class and Worker configuration from the live Sentinel.
export class PilotSentinelLease extends DurableObject {
  constructor(ctx,env){super(ctx,env);ctx.blockConcurrencyWhile(async()=>initPilot(ctx.storage.sql));}
  upload(node,action,input){return pilotEnabled(this.env)?executePilot(this.ctx.storage,node,action,input,Date.now,{internal:true}):disabled();}
  command(node,action,input){return pilotEnabled(this.env)?executePilot(this.ctx.storage,node,action,input):disabled();}
}
export default {fetch(request,env){return pilotRoute(request,env);}};
