import {mkdir,copyFile,readFile,writeFile,cp,rm} from 'node:fs/promises';
import {topicChoices} from './worker/topics.js';
await rm('dist',{recursive:true,force:true});await mkdir('dist/server',{recursive:true});await mkdir('dist/.openai',{recursive:true});
const [api,template,css,js]=await Promise.all(['api.js','index.html','style.css','app.js'].map(x=>readFile('worker/'+x,'utf8')));
const options = topicChoices.map(({value,label,description,prompt},index) => `
 <label class="topic">
  <input type="radio" name="topic" value="${value}" data-label="${label}" data-prompt="${prompt}" ${index===0?'checked':''}>
  <span class="topic-card">
   <span class="topic-icon ${value}"><svg class="icon" aria-hidden="true"><use href="#icon-${value}"></use></svg></span>
   <span class="topic-copy"><strong>${label}</strong><span>${description}</span></span>
   <span class="radio-dot" aria-hidden="true"></span>
  </span>
 </label>`).join('');
const html=template.replace('<!-- topic options -->',options);
const illustration=await readFile('worker/phone-line.webp');
const assets=JSON.stringify({'/':['text/html',html],'/style.css':['text/css',css],'/app.js':['text/javascript',js],
 '/phone-line.webp':['image/webp',illustration.toString('base64')]});
await writeFile('dist/server/index.js',api+'\nconst assets='+assets+String.raw`;
export default {async fetch(req,env){
 const path=new URL(req.url).pathname;
 if(path.startsWith('/api/')){try{return await api(req,env,path);}catch(e){console.error('Chat request failed',path,e?.name);return json({error:'Live chat is temporarily unavailable.'},503);}}
 const asset=Object.hasOwn(assets,path)&&assets[path];if(!asset)return new Response('Not found',{status:404});
 if(req.method!=='GET'&&req.method!=='HEAD')return new Response('Method not allowed',{status:405});
 const binary=asset[0]==='image/webp';
 const body=req.method==='HEAD'?null:binary?Uint8Array.from(atob(asset[1]),c=>c.charCodeAt(0)):asset[1];
 return new Response(body,{headers:{'content-type':asset[0]+(binary?'':'; charset=utf-8'),...headers,
 'permissions-policy':'camera=(), microphone=(), geolocation=()','content-security-policy':"default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'self'; form-action 'self'"}});
}};
`);
await copyFile('worker/topics.js','dist/server/topics.js');
await copyFile('.openai/hosting.json','dist/.openai/hosting.json');
await cp('drizzle','dist/drizzle',{recursive:true});
