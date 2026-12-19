import { topicChoices } from './topics.js';

const topics = new Set(topicChoices.map(topic => topic.value));
const grace = 45_000;
const reasons = new Set(['harassment','sexual','spam','other']);
const hex = /^[a-f0-9]{64}$/;
const roomId = /^[a-f0-9-]{36}$/;
const nonceId = /^[a-f0-9-]{36}$/;
const headers = {'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer'};
const json = (body,status=200)=>Response.json(body,{status,headers});
const matchSQL = `WITH pick AS MATERIALIZED (
 SELECT p.id FROM sessions p JOIN sessions me ON me.id=?
 WHERE p.id<>me.id AND p.topic=me.topic AND p.room IS NULL AND me.room IS NULL AND p.ended=0 AND me.ended=0
 AND p.seen>? AND me.seen>? AND NOT EXISTS(SELECT 1 FROM reports r WHERE
 (r.reporter=me.id AND r.peer=p.id) OR (r.reporter=p.id AND r.peer=me.id))
 ORDER BY p.queued,p.id LIMIT 1)
 UPDATE sessions SET room=?,ack=0 WHERE (id=? OR id IN (SELECT id FROM pick)) AND EXISTS(SELECT 1 FROM pick)`;
const sha=async(s)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))),n=>n.toString(16).padStart(2,'0')).join('');
async function limitedBody(req){
 const reader=req.body?.getReader();if(!reader)throw Error();
 const out=new Uint8Array(4096);let n=0;
 for(;;){const {done,value}=await reader.read();if(done)break;if(n+value.length>out.length){await reader.cancel();throw Error();}out.set(value,n);n+=value.length;}
 return JSON.parse(new TextDecoder().decode(out.subarray(0,n)));
}
export async function api(req,env,path){
 if(req.method!=='POST')return json({error:'Method not allowed.'},405);
 const origin=req.headers.get('origin');
 if(origin && origin!==new URL(req.url).origin)return json({error:'Invalid origin.'},403);
 if(!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'Expected JSON.'},415);
 let b;try{b=await limitedBody(req);}catch{return json({error:'Invalid request.'},400);}
 if(!b || typeof b!=='object' || typeof b.token!=='string' || !hex.test(b.token))return json({error:'Invalid session.'},400);
 if(!env.DB)return json({error:'Live chat is temporarily unavailable.'},503);
 const id=await sha(b.token),now=Date.now(), DB=env.DB;
 const q=(sql,...a)=>DB.prepare(sql).bind(...a);
 const me=()=>q('SELECT * FROM sessions WHERE id=?',id).first();
 const closeRoom = room => [
   q('UPDATE sessions SET ended=1 WHERE room=? AND EXISTS(SELECT 1 FROM sessions WHERE room=? AND id=?)',room,room,id),
   q('DELETE FROM messages WHERE room=? AND EXISTS(SELECT 1 FROM sessions WHERE room=? AND id=?)',room,room,id)
 ];
 if(path==='/api/join'){
  if(!topics.has(b.topic) || b.adult!==true)return json({error:'Choose a topic and confirm you’re 18 or older.'},400);
  const old=await me();
  if(old && !old.ended && old.room && old.seen>now-grace){
   if(old.topic===b.topic)return json({ok:true});
   return json({error:'Leave the current chat before starting a new one.'},409);
  }
  const statements=old?.room && !old.ended ? closeRoom(old.room) : [];
  statements.push(q(`INSERT INTO sessions(id,topic,seen,queued,room,ended,ack) VALUES(?,?,?,?,NULL,0,0)
   ON CONFLICT(id) DO UPDATE SET topic=excluded.topic,seen=excluded.seen,
   queued=CASE WHEN sessions.ended=0 AND sessions.seen>? AND sessions.topic=excluded.topic THEN sessions.queued ELSE excluded.queued END,
   room=NULL,ended=0,ack=0 WHERE sessions.ended=1 OR sessions.room IS NULL OR sessions.seen<=?`,id,b.topic,now,now,now-grace,now-grace),
   q(`DELETE FROM messages WHERE ts<? AND NOT EXISTS(
    SELECT 1 FROM sessions WHERE sessions.room=messages.room AND ended=0 AND seen>?)`,now-3600000,now-grace),
   q('DELETE FROM sessions WHERE seen<?',now-3600000),
   q('DELETE FROM reports WHERE ts<?',now-2592000000));
  await DB.batch(statements);
  return json({ok:true});
 }
 const s=await me();
 if(!s)return path==='/api/state' ? json({state:'ended'}) : json({error:'That session has ended.'},409);
 if(path==='/api/state'){
  if(b.room!=null && b.room!==s.room)return json({error:'You are not in that chat.'},409);
  if(s.ended || s.seen<=now-grace || !topics.has(s.topic)){if(s.room&&!s.ended)await DB.batch(closeRoom(s.room));return json({state:'ended'});}
  const seenUp=q('UPDATE sessions SET seen=? WHERE id=? AND ended=0',now,id);
  if(!s.room) await DB.batch([seenUp,q(matchSQL,id,now-grace,now-grace,crypto.randomUUID(),id)]);
  else await seenUp.run();
  const cur=await me();
  if(!cur||cur.ended)return json({state:'ended'});
  if(!cur.room)return json({state:'waiting'});
  const peer=await q('SELECT id,seen,ended,ack FROM sessions WHERE room=? AND id<>?',cur.room,id).first();
  if(!peer || peer.ended || peer.seen<=now-grace){await DB.batch(closeRoom(cur.room));return json({state:'ended'});}
  const after=Number.isSafeInteger(b.after)&&b.after>=0?b.after:0;
  if(b.room===cur.room && after>cur.ack)await q(`UPDATE sessions SET ack=MAX(ack,?) WHERE id=? AND room=?
   AND EXISTS(SELECT 1 FROM messages WHERE id=? AND room=?)`,after,id,cur.room,after,cur.room).run();
  const rows=await q('SELECT id,sender,nonce,message FROM messages WHERE room=? AND id>? ORDER BY id LIMIT 75',cur.room,after).all();
  return json({state:'matched',room:cur.room,topic:cur.topic,peerAck:peer.ack,reconnecting:peer.seen<now-7000,
   messages:rows.results.map(m=>({id:m.id,text:m.message,mine:m.sender===id,nonce:m.sender===id?m.nonce:null}))});
 }
 if(path==='/api/leave'){
  if(b.room!=null && s.room!==b.room)return json({error:'That chat already ended.'},409);
  if(b.room!=null)await DB.batch(closeRoom(b.room));
  else {
   // A match may have been assigned while the waiting browser was cancelling.
   await DB.batch([
    q('DELETE FROM messages WHERE room=(SELECT room FROM sessions WHERE id=?)',id),
    q('UPDATE sessions SET ended=1 WHERE id=? OR room=(SELECT room FROM sessions WHERE id=?)',id,id)
   ]);
  }
  return json({ok:true});
 }
 if(typeof b.room!=='string'||!roomId.test(b.room)||s.room!==b.room||s.ended||s.seen<=now-grace)return json({error:'That chat already ended.'},409);
 if(path==='/api/report'){
  if(!reasons.has(b.reason))return json({error:'Choose a reason.'},400);
  await DB.batch([
   q(`INSERT OR IGNORE INTO reports (reporter,peer,room,reason,ts)
    SELECT ?,id,room,?,? FROM sessions WHERE room=? AND id<>?
    AND EXISTS(SELECT 1 FROM sessions WHERE room=? AND id=? AND ended=0)`,id,b.reason,now,s.room,id,s.room,id),
   ...closeRoom(s.room)
  ]);
  return json({ok:true});
 }
 if(path==='/api/send'){
  if(typeof b.text!=='string'||typeof b.nonce!=='string'||!nonceId.test(b.nonce))return json({error:'Invalid message.'},400);
  const t=b.text.trim();if(!t||t.length>500)return json({error:'Use 1–500 characters.'},400);
  await q(`INSERT OR IGNORE INTO messages(room,sender,nonce,message,ts)
   SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM sessions WHERE room=? AND ended=0 AND seen>?)=2
   AND (SELECT COUNT(*) FROM messages WHERE sender=? AND ts>?)<8
   AND (SELECT COUNT(*) FROM messages WHERE room=?)<400`,
   s.room,id,b.nonce,t,now,s.room,now-grace,id,now-10000,s.room).run();
  const msg=await q('SELECT id FROM messages WHERE sender=? AND nonce=? AND room=?',id,b.nonce,s.room).first();
  return msg?json({id:msg.id}):json({error:'Chat unavailable or message limit reached. Wait a moment before trying again.'},429);
 }
 return json({error:'Not found.'},404);
}
