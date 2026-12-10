import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../work.js';

const WEB_PATHS = [
 '/',
 '/index.html',
 '/admin',
 '/admin.html',
 '/styles.css',
 '/app.js',
 '/assets/styles-12cbb9bfa9ba.css',
 '/assets/app-3c0b49dc9c93.js',
 '/logo.png',
 '/favicon.ico',
 '/robots.txt',
 '/unknown-page'
];

test('web UI routes return neutral 404 Not Found without touching DB',async()=>{
 for(const origin of ['https://chatai.io.vn','https://chatai.anhvn53.workers.dev']){
  for(const path of WEB_PATHS){
   const res=await worker.fetch(new Request(origin+path,{method:'GET'}),{},{});
   assert.equal(res.status,404,`${origin}${path} should return 404`);
   assert.equal(res.headers.get('Content-Type'),'text/plain; charset=utf-8');
   assert.equal(res.headers.get('Cache-Control'),'no-store');
   assert.equal(res.headers.get('X-Content-Type-Options'),'nosniff');
   assert.equal(res.headers.get('X-Robots-Tag'),'noindex, nofollow');
   const body=await res.text();
   assert.equal(body,'Not Found');
   assert.doesNotMatch(body,/chatai|chat ai|<html/i);
  }
  const head=await worker.fetch(new Request(origin+'/',{method:'HEAD'}),{},{});
  assert.equal(head.status,404);
  assert.equal(await head.text(),'');
 }
});

test('API health and email action routes remain active while web UI is disabled',async()=>{
 const health=await worker.fetch(new Request('https://chatai.io.vn/api/health',{method:'GET'}),{},{});
 assert.equal(health.status,200);
 const payload=await health.json();
 assert.equal(payload.success,true);
 assert.equal(payload.app,'Chat AI');

 for(const path of ['/email/verify','/email/reset']){
  const res=await worker.fetch(new Request('https://chatai.io.vn'+path,{method:'GET'}),{},{});
  assert.equal(res.status,200);
 }
});
