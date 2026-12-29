import {route,verifyToken} from './http.mjs';
import {isPilotOrigin,pilotEnabled,PILOT_LIMITS} from './pilot-policy.mjs';
const fail=(status,error)=>new Response(JSON.stringify({ok:false,error}),{status,headers:{'cache-control':'no-store','content-type':'application/json'}});
export async function pilotRoute(request,env,verify=verifyToken){
  const u=new URL(request.url);
  // No production host, custom domain, preview URL or localhost. Local simulation
  // uses an in-process Request with the synthetic pilot hostname, not a live URL.
  if(!isPilotOrigin(u.origin))return fail(404,'PILOT_HOST_REQUIRED');
  if(!pilotEnabled(env))return fail(503,'PILOT_DISABLED');
  if(u.pathname==='/v1/replica-upload'){
    const n=request.headers.get('content-length');
    if(!n||!/^\d+$/.test(n)||!Number.isSafeInteger(Number(n))||Number(n)<1||Number(n)>PILOT_LIMITS.maxFrameBytes)
      return fail(413,'FRAME_LIMIT');
  }
  return route(request,env,verify);
}
