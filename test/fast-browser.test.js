import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import {createBrowserScanner,findBrowser,readBrowserDocument,dismissOptionalLogin,hasVisibleChallenge} from '../lib/browser-scanner.js';
import {extractChannelVideos,extractChannelVideoData} from '../lib/videos.js';
import {ProfileError} from '../lib/tiktok.js';
import {createApp} from '../server.js';
import {createStore} from '../lib/store.js';
const username='nhatnam031096',id='7686876318604037384',second='7686876318604037385';
const url=`https://www.tiktok.com/@${username}/video/${id}`;
const profile={displayName:'Fixture Nhật Nam',followers:100,likes:200,videos:225,source:'browser'};
const video={id,username,url,views:1234,likes:100,comments:20,shares:3,saves:4,source:'browser',metricSource:'channel-list'};
const post=(base,path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});

test('navigation context failures retry document reads without reloading or leaking a generic browser error',async()=>{
 let calls=0;const page={isClosed:()=>false,evaluate:async()=>{calls++;if(calls<3)throw new Error('Execution context was destroyed, most likely because of a navigation.');return {html:'ready',text:'done',links:[],challenge:false};}};
 assert.equal((await readBrowserDocument(page)).html,'ready');assert.equal(calls,3);
 const moving={isClosed:()=>false,evaluate:async()=>{throw new Error('Unable to retrieve content because the page is navigating.');}};
 await assert.rejects(readBrowserDocument(moving,{timeoutMs:0}),e=>e.code==='BROWSER_NAVIGATION_ERROR');
});

test('malformed and partial hydration cannot abort a channel with readable public video links',()=>{
 const html=`<script id="SIGI_STATE">null</script><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify({__DEFAULT_SCOPE__:{'webapp.user-detail':{userInfo:{itemList:{}}},'webapp.user-post':{itemList:'not-array'}},ItemModule:{bad:{id,author:{uniqueId:123}}}})}</script><a href="/@${username}/video/${id}">Video</a>`;
 assert.deepEqual(extractChannelVideos(html,username).links,[url]);assert.deepEqual(extractChannelVideoData(null,username),[]);
});

test('fast import collects profile and channel videos once, never visits missing-detail pages, and caches recent profiles',async()=>{
 const store=createStore(':memory:');let channelCalls=0,profileCalls=0,detailCalls=0,discoverCalls=0;
 const browser={available:true,close:async()=>{},profile:async()=>{profileCalls++;return profile;},
  channel:async(name,options)=>{channelCalls++;assert.equal(options.delayMs,5000);assert.equal(options.limit,20);return {profile,videos:[video],links:[url,`https://www.tiktok.com/@${username}/video/${second}`],source:'browser',limited:true};},
  discover:async()=>{discoverCalls++;throw new Error('Unexpected duplicate channel visit');},video:async()=>{detailCalls++;throw new Error('Unexpected video visit');}};
 const {server,profiles,scans}=createApp({store,browserScanner:browser,profileFetcher:async()=>{throw new ProfileError('TIKTOK_CHALLENGE','Verify');}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${server.address().port}`;
 try{
  assert.equal((await post(base,'/api/accounts',{links:['@'+username],refreshProfiles:true,scanVideos:true,fastMode:true})).status,201);await profiles.done(username);await scans.done(username);
  assert.equal(channelCalls,1);assert.equal(discoverCalls,0);assert.equal(detailCalls,0);assert.equal(store.getVideo(username,id).views,1234);
  assert.equal(store.getVideo(username,second).views,null);assert.equal(store.getVideo(username,second).syncCode,'METRICS_UNAVAILABLE');assert.equal(scans.state(username).status,'partial');
  const captured=store.get(username).lastSuccessAt;
  let result=await post(base,`/api/accounts/${username}/refresh`,{fastMode:true,force:false}).then(r=>r.json());assert.equal(result.account.profileSync.cached,true);assert.equal(store.get(username).lastSuccessAt,captured);assert.equal(store.history(username).length,1);assert.equal(profileCalls,0);
  result=await post(base,`/api/accounts/${username}/refresh`,{fastMode:true,force:true}).then(r=>r.json());assert.equal(result.account.followers,100);assert.equal(profileCalls,1);assert.equal(store.history(username).length,2);
  assert.equal((await post(base,'/api/accounts',{links:['@unused'],fastMode:'yes'})).status,400);assert.equal(store.get('unused'),null);
 }finally{await new Promise(resolve=>server.close(resolve));store.close();}
});

test('browser closes recurring optional login prompts while idle but preserves a visible CAPTCHA', {skip:!findBrowser()},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'tiktok-login-close-'));let context;
 const scanner=createBrowserScanner({dataDir:directory,headless:true,settleMs:80,pacer:{wait:async()=>{},cooldown:()=>{}},launchContext:async(dir,options)=>{
  context=await chromium.launchPersistentContext(dir,{...options,chromiumSandbox:false,proxy:undefined});
  await context.route('https://www.tiktok.com/**',route=>route.fulfill({contentType:'text/html',body:`<html><body><a href="${url}">Video</a><script>window.closedPrompts=0;window.otherClosed=0;function showLogin(){const modal=document.createElement('div');modal.id='optional-auth-overlay';modal.innerHTML='<h2>Log in to TikTok</h2><button aria-label="Close" onclick="window.closedPrompts++;this.parentNode.remove()">×</button>';document.body.append(modal);}showLogin();</script><button aria-label="Close" onclick="window.otherClosed++">Other close</button></body></html>`}));
  return context;
 }});
 try{
  const result=await scanner.discover(username,{singlePage:true,limit:20,delayMs:0});assert.deepEqual(result.links,[url]);
  const page=context.pages()[0];assert.equal(await page.evaluate(()=>window.closedPrompts),1);assert.equal(await page.evaluate(()=>window.otherClosed),0);
  await page.evaluate(()=>showLogin());await page.waitForFunction(()=>window.closedPrompts===2,{},{timeout:5000});
  await page.evaluate(()=>{showLogin();const captcha=document.createElement('div');captcha.className='captcha_verify_container';captcha.textContent='Drag the slider to fit the puzzle';document.body.append(captcha);});
  assert.equal(await hasVisibleChallenge(page),true);assert.equal(await dismissOptionalLogin(page),false);assert.equal(await page.locator('#optional-auth-overlay').count(),1);assert.equal(await page.evaluate(()=>window.closedPrompts),2);
 }finally{await scanner.close();rmSync(directory,{recursive:true,force:true});}
});

test('quick browser snapshot reads profile and first-page metrics in one navigation with no scrolling', {skip:!findBrowser()},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'tiktok-quick-snapshot-'));let context,navigations=0;
 const data={__DEFAULT_SCOPE__:{'webapp.user-detail':{userInfo:{user:{uniqueId:username,nickname:'Fixture'},stats:{followerCount:100,heartCount:200,videoCount:225},itemList:[{id,author:{uniqueId:username},stats:{playCount:1234,diggCount:100}}]}}}};
 const scanner=createBrowserScanner({dataDir:directory,headless:true,settleMs:50,pacer:{wait:async()=>{},cooldown:()=>{}},launchContext:async(dir,options)=>{
  context=await chromium.launchPersistentContext(dir,{...options,chromiumSandbox:false,proxy:undefined});await context.route('https://www.tiktok.com/**',route=>{navigations++;return route.fulfill({contentType:'text/html',body:`<html><body><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(data)}</script><script>window.scrolls=0;window.scrollBy=()=>window.scrolls++;</script></body></html>`});});return context;
 }});
 try{const value=await scanner.channel(username,{limit:20,delayMs:0});assert.equal(value.profile.followers,100);assert.equal(value.videos[0].views,1234);assert.equal(navigations,1);assert.equal(await context.pages()[0].evaluate(()=>window.scrolls),0);}
 finally{await scanner.close();rmSync(directory,{recursive:true,force:true});}
});

test('CAPTCHA extension preference persists without claiming an installed solver or exposing credentials',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'tiktok-captcha-settings-'));const settingsPath=join(directory,'settings.json');
 const scanner=createBrowserScanner({dataDir:join(directory,'profile'),settingsPath,browserPath:null});
 try{
  assert.equal(scanner.captchaStatus().mode,'manual');assert.equal(scanner.setCaptchaMode('extension').mode,'extension');assert.equal(scanner.captchaStatus().providerVerified,false);
  assert.deepEqual(JSON.parse(readFileSync(settingsPath,'utf8')),{captchaMode:'extension'});
  assert.throws(()=>scanner.setCaptchaMode('unknown'),e=>e.code==='BAD_REQUEST');
  const reopened=createBrowserScanner({dataDir:join(directory,'profile'),settingsPath,browserPath:null});assert.equal(reopened.captchaStatus().mode,'extension');await reopened.close();
 }finally{await scanner.close();rmSync(directory,{recursive:true,force:true});}
});
