import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
export function setup(){
 const db=new DatabaseSync(':memory:');
 db.exec(readFileSync(new URL('./drizzle/0000_initial.sql',import.meta.url),'utf8'));
 function prep(sql){const stmt=db.prepare(sql);return {bind(...v){return {
 first:()=>stmt.get(...v)||null,all:()=>({results:stmt.all(...v)}),run:()=>stmt.run(...v)
 };}};}
 const DB={prepare:prep,async batch(stmts){db.exec('BEGIN');try {const all=stmts.map(s=>s.run());db.exec('COMMIT');return all;}catch(e){db.exec('ROLLBACK');throw e;}}};
 // D1 serializes statements; the local server serializes Worker invocations to emulate that.
 return {DB,db};
}
export async function startLocal(port = 0) {
 const {default:app}=await import('./dist/server/index.js'); const env=setup();
 let pending=Promise.resolve();
 const server=createServer(async (req,res)=>{
  const chunks=[];let bytes=0;
  for await(const chunk of req){
   bytes+=chunk.length;
   if(bytes>4096){res.writeHead(413);res.end('Request too large');return;}
   chunks.push(chunk);
  }
  const body=Buffer.concat(chunks);
  const r=new Request('http://'+req.headers.host+req.url,{method:req.method,headers:req.headers,body:body.length?body:undefined});
  const next=pending.then(()=>app.fetch(r,env));pending=next.catch(()=>{});
  try{const result=await next;res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));}
  catch{res.writeHead(500);res.end('Server error');}
 });
 await new Promise((ready, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', ready);
 });
 return server;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 const server = await startLocal(Number(process.env.PORT || 8787));
 console.log('Common Ground is running at http://127.0.0.1:'+server.address().port);
}
