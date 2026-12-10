import {test} from 'node:test';
import assert from 'node:assert/strict';
import {socialAuthAPI,oauthUserInfo,oauthOrigin} from '../work.js';
class DB{
 flows=new Map();tickets=new Map();tokens=new Map();
 user={username:'existing',fullname:'Existing User',account_status:'active',session_epoch:0,tier:'pro',expires_at:'2099-01-01',email:'user@example.com'};
 linked=true;
 prepare(sql){const db=this;let a=[];return {
  bind(...v){a=v;return this;},
  async all(){return {results:['account_status','deleted_at','created_at','session_epoch'].map(name=>({name}))};},
  async first(){
   if(sql.includes('provider_credentials'))return null;
   if(sql.includes('oauth_flows'))return db.flows.get(a[0])||null;
   if(sql.includes('oauth_tickets'))return db.tickets.get(a[0])||null;
   if(sql.includes('oauth_identities'))return db.linked?{owner:'existing'}:null;
   if(sql.includes('account_tokens'))return db.tokens.get(a[0])||null;
   if(sql.includes('email_identities'))return null;
   if(sql.includes('lower(trim(email))'))return {username:'existing'};
   if(sql.includes('FROM users'))return db.user;
   return null;
  },
  async run(){
   if(sql.startsWith('INSERT INTO oauth_flows')){const [state_hash,browser_hash,provider,client_id,verifier,link_owner,expires]=a;db.flows.set(state_hash,{state_hash,browser_hash,provider,client_id,verifier,link_owner,expires,used:0});}
   if(sql.startsWith('UPDATE oauth_flows')){const row=db.flows.get(a[0]);if(!row||row.used||row.expires<=a[1])return {meta:{changes:0}};row.used=1;}
   if(sql.startsWith('INSERT INTO oauth_tickets')){const [ticket_hash,owner,expires]=a;db.tickets.set(ticket_hash,{ticket_hash,owner,expires,used:0});}
   if(sql.startsWith('UPDATE oauth_tickets')){const row=db.tickets.get(a[0]);if(!row||row.used||row.expires<=a[1])return {meta:{changes:0}};row.used=1;}
   if(sql.startsWith('INSERT INTO account_tokens')){const [digest,username,epoch,expires_at]=a;db.tokens.set(digest,{username,epoch,expires_at});}
   return {meta:{changes:1}};
  }
 };}
 async batch(statements){return Promise.all(statements.map(s=>s.run()));}
}
const origin='https://chatai.io.vn';
const environment=()=>({DB:new DB(),ADMIN_KEY:'test-only-admin-secret',GOOGLE_CLIENT_ID:'test-client',GOOGLE_CLIENT_SECRET:'test-client-secret',FACEBOOK_CLIENT_ID:'test-facebook',FACEBOOK_CLIENT_SECRET:'test-facebook-secret'});
const req=(path,cookie='',originHeader=origin,method='POST')=>new Request(origin+path,{method,headers:{Origin:originHeader,Cookie:cookie}});
const cookies=r=>r.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
const fakeGoogle=async(url,options)=>{
 if(url.includes('/token')){assert.match(options.body,/code_verifier=/);return Response.json({access_token:'test-token'});}
 assert.equal(options.headers.Authorization,'Bearer test-token');return Response.json({sub:'google-subject',email:'user@example.com',email_verified:true,name:'User'});
};
async function start(env){const response=await socialAuthAPI(env,req('/api/auth/google/start'),'/api/auth/google/start');const data=await response.json();return{response,data,state:new URL(data.authorization_url).searchParams.get('state'),cookie:cookies(response)};}
test('authorization start uses state, PKCE and an HttpOnly cookie; no client secret sent to browser',async()=>{
 const env=environment(),flow=await start(env),target=new URL(flow.data.authorization_url);
 assert.equal(target.origin,'https://accounts.google.com');assert.equal(target.searchParams.get('code_challenge_method'),'S256');
 assert.equal(target.searchParams.get('redirect_uri'),origin+'/api/auth/google/callback');
 assert.ok(target.searchParams.get('code_challenge'));assert.match(flow.response.headers.get('Set-Cookie'),/HttpOnly; Secure; SameSite=Lax/);
 assert.ok(!JSON.stringify(flow.data).includes(env.GOOGLE_CLIENT_SECRET));
 const r=await socialAuthAPI(env,req('/api/auth/google/start','','https://evil.test'),'/api/auth/google/start');assert.equal(r.status,403);
});
test('a callback from a different browser, expired state and callback replay cannot sign in',async()=>{
 const env=environment(),flow=await start(env);let sends=0;
 const callback='/api/auth/google/callback?code=code&state='+flow.state;
 let r=await socialAuthAPI(env,req(callback,'','', 'GET'),'/api/auth/google/callback',{},()=>{sends++;});assert.match(r.headers.get('Location'),/oauth_error=state/);assert.equal(sends,0);
 env.DB.flows.values().next().value.expires=0;
 r=await socialAuthAPI(env,req(callback,flow.cookie,'','GET'),'/api/auth/google/callback',{},()=>{sends++;});assert.match(r.headers.get('Location'),/oauth_error=state/);assert.equal(sends,0);
});
test('successful OAuth callback exchanges a one-use cookie ticket for the shared account session',async()=>{
 const env=environment(),flow=await start(env),callback='/api/auth/google/callback?code=code&state='+flow.state;
 let r=await socialAuthAPI(env,req(callback,flow.cookie,'','GET'),'/api/auth/google/callback',{},fakeGoogle);
 assert.equal(r.headers.get('Location'),origin+'/?oauth=complete');assert.ok(!r.headers.get('Location').includes('session:'));
 const ticketCookie=cookies(r);
 let replay=await socialAuthAPI(env,req(callback,flow.cookie,'','GET'),'/api/auth/google/callback',{},()=>{throw Error('must not fetch');});assert.match(replay.headers.get('Location'),/oauth_error=state/);
 r=await socialAuthAPI(env,req('/api/auth/exchange',ticketCookie),'/api/auth/exchange');const data=await r.json();
 assert.equal(data.username,'existing');assert.equal(data.is_system,false);assert.match(data.session_token,/^session:/);assert.ok(!JSON.stringify(data).includes('test-client-secret'));
 r=await socialAuthAPI(env,req('/api/auth/exchange',ticketCookie),'/api/auth/exchange');assert.equal(r.status,401);
});
test('matching email does not take over an existing account',async()=>{
 const env=environment();env.DB.linked=false;const flow=await start(env),callback='/api/auth/google/callback?code=code&state='+flow.state;
 const r=await socialAuthAPI(env,req(callback,flow.cookie,'','GET'),'/api/auth/google/callback',{},fakeGoogle);
 assert.match(r.headers.get('Location'),/oauth_error=email_in_use/);assert.equal(env.DB.tickets.size,0);assert.equal(env.DB.tokens.size,0);
});
test('provider availability does not expose credentials and disabled providers cannot start',async()=>{
 const env=environment();delete env.GOOGLE_CLIENT_SECRET;delete env.FACEBOOK_CLIENT_SECRET;
 let r=await socialAuthAPI(env,req('/api/auth/providers','','','GET'),'/api/auth/providers');assert.deepEqual((await r.json()).providers,{google:false,facebook:false});
 r=await socialAuthAPI(env,req('/api/auth/google/start'),'/api/auth/google/start');assert.equal(r.status,503);assert.equal(env.DB.flows.size,0);
});
test('Facebook tokens stay on the server and profile requests include app-secret proof',async()=>{
 const calls=[];const result=await oauthUserInfo('facebook',{client_id:'app',secret:'secret',version:'v24.0'},'code','verifier',origin+'/api/auth/facebook/callback',async(url,options)=>{calls.push({url,options});return calls.length===1?Response.json({access_token:'private-fb-token'}):Response.json({id:'123',name:'Facebook User'});});
 assert.equal(result.subject,'123');assert.equal(calls[0].options.method,'POST');assert.equal(calls[1].options.headers.Authorization,'Bearer private-fb-token');assert.ok(new URL(calls[1].url).searchParams.get('appsecret_proof'));assert.ok(!calls[1].url.includes('private-fb-token'));
});
test('callback origin must be HTTPS and cannot contain redirect paths',()=>{
 assert.equal(oauthOrigin({}),origin);assert.throws(()=>oauthOrigin({AUTH_PUBLIC_ORIGIN:'https://example.com/redirect'}));assert.throws(()=>oauthOrigin({AUTH_PUBLIC_ORIGIN:'http://example.com'}));
});
