// This policy belongs exclusively to a throwaway pilot; no production names or secrets.
export const PILOT_PROTOCOL='disconnection-sentinel-pilot-4d3-v1';
export const PILOT_WORKER='disconnection-sentinel-pilot';
export const PILOT_BUCKET='disconnection-sentinel-incrementals-pilot';
export const PILOT_LIMITS=Object.freeze({maxBytes:2*1024*1024,maxObjects:16,maxAttempts:32,maxReads:64,maxFrameBytes:256*1024,maxRpc:256});
export function isPilotOrigin(input){
  try{
    const u=new URL(input);
    return u.protocol==='https:'&&/^disconnection-sentinel-pilot\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.workers\.dev$/.test(u.hostname)&&!u.port&&!u.username&&!u.password&&u.pathname==='/'&&!u.search&&!u.hash;
  }catch{return false;}
}
export const pilotEnabled=env=>env.PILOT_PROTOCOL===PILOT_PROTOCOL&&env.REPLICA_UPLOADS==='enabled'&&Boolean(env.REPLICA_R2);
