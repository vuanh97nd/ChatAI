import {test} from 'node:test';
import assert from 'node:assert/strict';
import {falGenerationAPI,validateMediaModels,falQueueURL,falAssetURL} from '../work.js';

class DB {
 jobs=new Map();
 prepare(sql){let args=[];const db=this;return {
  bind(...v){args=v;return this;},
  async first(){if(sql.includes('support_rate'))return {hits:1};return db.jobs.get(args[0])||null;},
  async run(){
   if(sql.startsWith('INSERT OR IGNORE INTO media_gateway_jobs')){
    const [id,owner,kind,model]=args;if(db.jobs.has(id))return {meta:{changes:0}};
    db.jobs.set(id,{id,owner,kind,model,status:'submitting',tracking:'{}'});return {meta:{changes:1}};
   }
   if(sql.startsWith('UPDATE media_gateway_jobs')){
    const job=db.jobs.get(args.at(-1));
    if(sql.includes("status='queued'")){job.status='queued';job.tracking=args[0];}
    else if(sql.includes("status='completed'")){job.status='completed';job.tracking=args[0];}
    else if(sql.includes("status='failed'"))job.status='failed';else job.status=args[0];
   }
   return {meta:{changes:1}};
  }
 };}
}
const owner={username:'alice'},id='12345678-1234-1234-1234-123456789abc';
const models=[{id:'wan',name:'Wan',kind:'video',endpoint:'fal-ai/wan/v2.7/text-to-video'},{id:'edit',name:'Edit',kind:'image-edit',endpoint:'fal-ai/flux-pro/kontext'}];
const cfg={key:'test-only-not-real-key',models};
const paths={create:'/api/media/generation/create',status:'/api/media/generation/status',content:'/api/media/generation/content'};
test('registry and upstream URLs restrict where secret credentials can be sent',()=>{
 assert.equal(validateMediaModels(models),true);
 assert.equal(validateMediaModels([...models,models[0]]),false);
 assert.equal(validateMediaModels([{...models[0],endpoint:'https://evil.test'}]),false);
 assert.throws(()=>falQueueURL('https://queue.fal.run.evil.test/steal'));
 assert.throws(()=>falQueueURL('https://queue.fal.run@evil.test/steal'));
 assert.throws(()=>falAssetURL('http://localhost/private'));
 assert.equal(falAssetURL('https://v3.fal.media/files/output.mp4'),'https://v3.fal.media/files/output.mp4');
});
test('video submit/poll/download preserves chosen model, ownership and idempotence',async()=>{
 const env={DB:new DB()},calls=[];
 const send=async(url,options)=>{
  calls.push({url,options});
  if(options.method==='POST')return Response.json({request_id:'job',status_url:'https://queue.fal.run/fal-ai/wan/requests/job/status',response_url:'https://queue.fal.run/fal-ai/wan/requests/job'});
  if(url.endsWith('/status'))return Response.json({status:'COMPLETED'});
  if(url.includes('/requests/'))return Response.json({video:{url:'https://v3.fal.media/files/test.mp4'}});
  assert.equal(options.headers,undefined);return new Response('video-content',{headers:{'Content-Type':'video/mp4'}});
 };
 const body={request_id:id,media_model:'wan',prompt:'A river at sunrise'};
 let r=await falGenerationAPI(env,owner,paths.create,body,cfg,send);assert.equal((await r.json()).status,'queued');
 assert.equal(calls[0].url,'https://queue.fal.run/fal-ai/wan/v2.7/text-to-video');
 assert.equal(JSON.parse(calls[0].options.body).prompt,body.prompt);
 await falGenerationAPI(env,owner,paths.create,body,cfg,send);assert.equal(calls.length,1);
 r=await falGenerationAPI(env,{username:'bob'},paths.status,{id},cfg,send);assert.equal(r.status,404);assert.equal(calls.length,1);
 r=await falGenerationAPI(env,owner,paths.status,{id},cfg,send);assert.equal((await r.json()).status,'completed');
 r=await falGenerationAPI(env,owner,paths.content,{id},cfg,send);assert.equal(await r.text(),'video-content');
});
test('image editing sends the original image and returns an edited image',async()=>{
 const env={DB:new DB()},image={mime:'image/jpeg',data:Buffer.from([255,216,255,0]).toString('base64')};
 let payload;
 const send=async(url,options)=>{
  if(options.method==='POST'){payload=JSON.parse(options.body);return Response.json({status_url:'https://queue.fal.run/fal-ai/flux-pro/requests/job/status',response_url:'https://queue.fal.run/fal-ai/flux-pro/requests/job'});}
  if(url.endsWith('/status'))return Response.json({status:'COMPLETED'});
  if(url.includes('/requests/'))return Response.json({images:[{url:'https://v3.fal.media/files/edited.png'}]});
  return new Response('edited-image',{headers:{'Content-Type':'image/png'}});
 };
 let r=await falGenerationAPI(env,owner,paths.create,{request_id:id,media_model:'edit',prompt:'Change the background',image},cfg,send);
 assert.equal(r.status,200);assert.equal(payload.image_url,'data:image/jpeg;base64,'+image.data);
 await falGenerationAPI(env,owner,paths.status,{id},cfg,send);
 r=await falGenerationAPI(env,owner,paths.content,{id},cfg,send);assert.equal(r.headers.get('Content-Type'),'image/png');
});
test('ambiguous submissions are not submitted again; missing keys never send paid requests',async()=>{
 const env={DB:new DB()};let calls=0;
 const send=async()=>{calls++;throw new Error('Timeout');};
 const body={request_id:id,media_model:'wan',prompt:'A mountain'};
 let r=await falGenerationAPI(env,owner,paths.create,body,{...cfg,key:''},send);assert.equal(r.status,503);assert.equal(calls,0);
 r=await falGenerationAPI(env,owner,paths.create,body,cfg,send);assert.equal(r.status,502);
 r=await falGenerationAPI(env,owner,paths.create,body,cfg,send);assert.equal((await r.json()).status,'unconfirmed');assert.equal(calls,1);
});
