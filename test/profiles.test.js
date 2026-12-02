import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import {createApp} from '../server.js';
import {createStore} from '../lib/store.js';
import {createBrowserScanner,findBrowser} from '../lib/browser-scanner.js';
import {parseUsername,extractProfile,extractProfileData,ProfileError} from '../lib/tiktok.js';

// Synthetic fixtures use the reported username, never seed production account counters.
const username='thunder.movies7';
const info={user:{uniqueId:username,nickname:'Fixture Movies',signature:'Synthetic public bio'},stats:{followerCount:1234,followingCount:4,heartCount:5678,videoCount:7}};
const profile={...extractProfileData({userInfo:info},username),source:'browser'};
const item={id:'7686876318604037384',username,url:`https://www.tiktok.com/@${username}/video/7686876318604037384`,views:10,source:'browser',metricSource:'video-detail'};
const post=(base,path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
const listen=async server=>{await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return `http://127.0.0.1:${server.address().port}`;};

test('profile parsing accepts dotted username, mixes partial stats versions and validates the actual owner',()=>{
 assert.equal(parseUsername('https://www.tiktok.com/@thunder.movies7'),username);
 const parsed=extractProfileData({userInfo:{...info,statsV2:{followerCount:'2345',heartCount:null}}},username);
 assert.equal(parsed.followers,2345);assert.equal(parsed.likes,5678);assert.equal(parsed.videos,7);
 assert.equal(extractProfileData({userInfo:{...info,user:{uniqueId:'other'}}},username),null);
 assert.equal(extractProfileData(null,username),null);
 assert.throws(()=>extractProfile('<html><p class="_wafchallengeid">Please wait</p></html>',username),e=>e.code==='TIKTOK_CHALLENGE');
});

test('first import waits for browser verification, then saves profile before starting video discovery',async()=>{
 const store=createStore(':memory:');let release,entered;const ready=new Promise(resolve=>entered=resolve);const gate=new Promise(resolve=>release=resolve);
 const events=[];let htmlCalls=0,browserCalls=0;
 const browser={available:true,close:async()=>{},profile:async(name,options)=>{
  assert.equal(name,username);browserCalls++;events.push('profile-browser');
  options.onProgress({phase:'verification',message:'Complete verification in Chrome',nextAt:null});entered();await gate;events.push('profile-read');return profile;
 }};
 const {server,profiles,scans}=createApp({store,browserScanner:browser,profileFetcher:async()=>{htmlCalls++;throw new ProfileError('TIKTOK_CHALLENGE','HTML challenge');},
  videoDiscoverer:async()=>{events.push('videos');assert.equal(store.get(username).followers,1234);return {links:[item.url],videos:[item],source:'browser',limited:false};},videoFetcher:async()=>item});
 const base=await listen(server);
 try{
  const imported=await post(base,'/api/accounts',{links:['https://www.tiktok.com/@'+username],refreshProfiles:true,scanVideos:true});assert.equal(imported.status,201);await ready;
  const status=await fetch(base+'/api/accounts').then(r=>r.json());const account=status.accounts[0];
  assert.equal(account.followers,null);assert.equal(account.profileSync.phase,'verification');assert.equal(account.videoScan,null);assert.equal('controller' in account.profileSync,false);assert.equal(store.history(username).length,0);
  const edited=await fetch(base+`/api/accounts/${username}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({notes:'Keep the note while loading'})}).then(r=>r.json());assert.equal(edited.account.profileSync.phase,'verification');
  let duplicateReceived;const received=new Promise(resolve=>duplicateReceived=resolve);
  server.on('request',request=>{if(request.url===`/api/accounts/${username}/refresh`)request.once('end',()=>setImmediate(duplicateReceived));});
  const duplicate=post(base,`/api/accounts/${username}/refresh`,{});await received;release();await profiles.done(username);await scans.done(username);await duplicate;
  assert.equal(store.get(username).displayName,'Fixture Movies');assert.equal(store.get(username).followers,1234);assert.equal(store.history(username).length,1);
  assert.equal(store.get(username).notes,'Keep the note while loading');
  assert.equal(htmlCalls,1);assert.equal(browserCalls,1);assert.deepEqual(events,['profile-browser','profile-read','videos']);assert.equal(scans.state(username).status,'completed');
 }finally{release();await new Promise(resolve=>server.close(resolve));store.close();}
});

test('batch import finishes all initial profiles before queuing long video scans',async()=>{
 const store=createStore(':memory:');const events=[];
 const {server,profiles,scans}=createApp({store,profileFetcher:async name=>{events.push('profile:'+name);return {...profile,source:'public-page'};},
  videoDiscoverer:async name=>{events.push('videos:'+name);return {links:[`https://www.tiktok.com/@${name}/video/${item.id}`],videos:[{...item,username:name,url:`https://www.tiktok.com/@${name}/video/${item.id}`}],source:'browser',limited:false};},videoFetcher:async()=>item});
 const base=await listen(server);
 try{
  await post(base,'/api/accounts',{links:['@'+username,'@another.channel'],scanVideos:true});await profiles.done('another.channel');await Promise.all([scans.done(username),scans.done('another.channel')]);
  assert.deepEqual(events,['profile:'+username,'profile:another.channel','videos:'+username,'videos:another.channel']);
 }finally{await new Promise(resolve=>server.close(resolve));store.close();}
});

test('profile cancellation during verification leaves the account saved and does not start videos',async()=>{
 const store=createStore(':memory:');let entered;const ready=new Promise(resolve=>entered=resolve);
 const {server,profiles,scans}=createApp({store,profileFetcher:async()=>{throw new ProfileError('PROFILE_UNAVAILABLE','No HTML');},
  browserScanner:{available:true,close:async()=>{},profile:async(name,options)=>{
   options.onProgress({phase:'verification',message:'Waiting'});entered();await new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new ProfileError('SCAN_CANCELLED','Stopped')),{once:true}));
  }}});
 const base=await listen(server);
 try{
  await post(base,'/api/accounts',{links:['@'+username],scanVideos:true});await ready;assert.equal((await post(base,`/api/accounts/${username}/refresh/cancel`,{})).status,200);await profiles.done(username);
  assert.equal(store.get(username).syncCode,'PROFILE_CANCELLED');assert.equal(store.history(username).length,0);assert.equal(scans.state(username),null);assert.equal(profiles.state(username).status,'cancelled');
 }finally{await new Promise(resolve=>server.close(resolve));store.close();}
});

test('profile 429 is reported without falling back to another request and preserves previous data',async()=>{
 const store=createStore(':memory:');store.add(username);store.success(username,{...profile,source:'public-page'});let browserCalls=0;
 const {server}=createApp({store,profileFetcher:async()=>{throw new ProfileError('RATE_LIMITED','Wait before retrying');},browserScanner:{available:true,close:async()=>{},profile:async()=>{browserCalls++;return profile;}}});
 const base=await listen(server);
 try{
  const account=await post(base,`/api/accounts/${username}/refresh`,{}).then(r=>r.json());assert.equal(account.account.syncCode,'RATE_LIMITED');assert.equal(account.account.profileSync.errorCode,'RATE_LIMITED');assert.equal(account.account.followers,1234);assert.equal(browserCalls,0);assert.equal(store.history(username).length,1);
 }finally{await new Promise(resolve=>server.close(resolve));store.close();}
});

test('browser profile loader waits for visible verification and prefers the settled profile JSON', {skip:!findBrowser()},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'tiktok-profile-fixture-'));let context;const requests=[],progress=[];
 const oldInfo={...info,stats:{followerCount:1}};
 const scanner=createBrowserScanner({dataDir:directory,headless:false,settleMs:50,pacer:{wait:async()=>{},cooldown:()=>{}},launchContext:async(dir,options)=>{
  context=await chromium.launchPersistentContext(dir,{...options,headless:true,chromiumSandbox:false,proxy:undefined});
  await context.route('https://www.tiktok.com/**',async route=>{
   const path=new URL(route.request().url()).pathname;requests.push(path);
   if(path==='/api/user/detail/'){await new Promise(resolve=>setTimeout(resolve,100));return route.fulfill({contentType:'application/json',body:JSON.stringify({userInfo:info})});}
   return route.fulfill({contentType:'text/html',body:`<html><body><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({__DEFAULT_SCOPE__:{'webapp.user-detail':{userInfo:oldInfo}}})}</script><div class="captcha-verify-container">Complete the CAPTCHA<button onclick="this.parentNode.remove();fetch('/api/user/detail/')">Continue fixture</button></div></body></html>`});
  });return context;
 }});
 let click;
 try{
  const result=await scanner.profile(username,{delayMs:0,onProgress:value=>{progress.push(value);if(value.phase==='verification')click=context.pages()[0].getByRole('button',{name:'Continue fixture'}).click();}});await click;
  assert.equal(progress.some(value=>value.phase==='verification'),true);assert.equal(result.followers,1234);assert.equal(result.likes,5678);assert.equal(result.videos,7);assert.equal(result.source,'browser');
  assert.deepEqual(requests,['/@'+username,'/api/user/detail/']);assert.equal(context.pages().length,1);
 }finally{await scanner.close();rmSync(directory,{recursive:true,force:true});}
});
test('first browser profile load waits for a late JavaScript request instead of failing with blank counters', {skip:!findBrowser()},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'tiktok-profile-cold-'));let requests=0;
 const scanner=createBrowserScanner({dataDir:directory,headless:true,settleMs:30,profileTimeoutMs:3000,pacer:{wait:async()=>{},cooldown:()=>{}},launchContext:async(dir,options)=>{
  const context=await chromium.launchPersistentContext(dir,{...options,chromiumSandbox:false,proxy:undefined});
  await context.route('https://www.tiktok.com/**',route=>{
   if(route.request().url().includes('/api/user/detail/')){requests++;return route.fulfill({contentType:'application/json',body:JSON.stringify({userInfo:info})});}
   return route.fulfill({contentType:'text/html',body:'<html><body>Loading profile<script>setTimeout(()=>fetch("/api/user/detail/"),900)</script></body></html>'});
  });return context;
 }});
 try{const value=await scanner.profile(username,{delayMs:0});assert.equal(value.followers,1234);assert.equal(requests,1);}
 finally{await scanner.close();rmSync(directory,{recursive:true,force:true});}
});
