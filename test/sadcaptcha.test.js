import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import {createCaptchaCredentials,createSadCaptchaClient,createSadCaptchaSolver} from '../lib/sadcaptcha.js';
import {createBrowserScanner,findBrowser} from '../lib/browser-scanner.js';
import {createApp} from '../server.js';
import {createStore} from '../lib/store.js';

const fixtureKey='not-a-real-sadcaptcha-key';
const image=color=>'data:image/svg+xml;base64,'+Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="210"><rect width="320" height="210" fill="${color}"/></svg>`).toString('base64');
function challengeHtml(type,{accept=true,modern=false}={}){
 const images=type==='rotate'?`<img ${modern?'':'data-testid="whirl-outer-img"'} src="${image('red')}" style="width:210px;height:210px"><img ${modern?'class="cap-absolute"':'data-testid="whirl-inner-img"'} src="${image('blue')}" style="position:absolute;width:128px;height:128px;left:41px;top:41px">`:
  `<img id="captcha-verify-image" src="${image('red')}" style="width:320px;height:180px"><div class="${modern?'cap-absolute':'piece-container'}" id="piece" style="position:absolute;left:0;top:40px"><img class="${modern?'':'captcha_verify_img_slide'}" draggable="false" src="${image('blue')}" style="width:50px;height:50px"></div>`;
 return `<html><body><div class="captcha-verify-container" style="position:relative;width:380px;height:340px"><div style="position:relative;height:220px">${images}</div><div class="${modern?'cap-rounded-full':'captcha_verify_slide--slidebar'}" id="track" style="position:relative;width:300px;height:40px;background:#999"><div draggable="true" id="thumb" style="position:absolute;left:0;top:0;width:60px;height:40px"><button class="secsdk-captcha-drag-icon" style="width:60px;height:40px">→</button></div></div></div><script>
 let dragging=false,start=0,initial=0;window.released=false;
 const thumb=document.querySelector('#thumb'),track=document.querySelector('#track');
 thumb.addEventListener('mousedown',event=>{event.preventDefault();dragging=true;start=event.clientX;initial=parseFloat(thumb.style.left);});
 document.addEventListener('mousemove',event=>{if(!dragging)return;const left=Math.max(0,Math.min(240,initial+event.clientX-start));thumb.style.left=left+'px';${type==='puzzle'?"document.querySelector('#piece').style.left=(left*0.92)+'px';":''}});
 document.addEventListener('mouseup',()=>{if(!dragging)return;dragging=false;window.released=true;const position=${type==='rotate'?'parseFloat(thumb.style.left)':'parseFloat(document.querySelector("#piece").style.left)'};if(${accept}&&Math.abs(position-${type==='rotate'?60:160})<3){document.querySelector('.captcha-verify-container').remove();fetch('/api/user/detail/');}});
 </script></body></html>`;
}

test('SadCaptcha transport validates answers, sends only challenge images and hides secrets in failures',async()=>{
 let requests=0;const client=createSadCaptchaClient({getKey:()=>fixtureKey,fetcher:async(url,options)=>{
  requests++;const parsed=new URL(url);assert.equal(parsed.origin,'https://www.sadcaptcha.com');assert.equal(parsed.searchParams.get('licenseKey'),fixtureKey);assert.equal(options.redirect,'error');assert.deepEqual(JSON.parse(options.body),{outerImageB64:'YQ==',innerImageB64:'Yg=='});return new Response('{"angle":90}');
 }});
 assert.equal((await client.solve('rotate',{outerImageB64:'YQ==',innerImageB64:'Yg=='})).angle,90);assert.equal(requests,1);
 const missing=createSadCaptchaClient({getKey:()=>'',fetcher:async()=>{throw new Error('must not send');}});
 await assert.rejects(missing.solve('rotate',{}),e=>e.code==='CAPTCHA_KEY_REQUIRED');
 const leaking=createSadCaptchaClient({getKey:()=>fixtureKey,fetcher:async()=>{throw new Error('Failed URL licenseKey='+fixtureKey);}});
 await assert.rejects(leaking.solve('puzzle',{puzzleImageB64:'YQ==',pieceImageB64:'Yg=='}),e=>e.code==='CAPTCHA_NETWORK_ERROR'&&!e.message.includes(fixtureKey));
 for(const status of [401,402,429,500]){
  const bad=createSadCaptchaClient({getKey:()=>fixtureKey,fetcher:async()=>new Response(fixtureKey,{status})});
  await assert.rejects(bad.solve('rotate',{outerImageB64:'YQ==',innerImageB64:'Yg=='}),e=>e.code.startsWith('CAPTCHA_')&&!e.message.includes(fixtureKey));
 }
 for(const body of ['{}','{"angle":361}','{"angle":null}',JSON.stringify({angle:fixtureKey})]){
  const bad=createSadCaptchaClient({getKey:()=>fixtureKey,fetcher:async()=>new Response(body)});
  await assert.rejects(bad.solve('rotate',{outerImageB64:'YQ==',innerImageB64:'Yg=='}),e=>e.code==='CAPTCHA_BAD_RESPONSE'&&!e.message.includes(fixtureKey));
 }
});

test('secret configuration is private, environment keys take priority and HTTP responses never return key values',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'sadcaptcha-secrets-'));const path=join(directory,'key.json');
 const credentials=createCaptchaCredentials(path,{environment:{}});const store=createStore(':memory:');
 const scanner=createBrowserScanner({dataDir:join(directory,'browser'),browserPath:null,captchaCredentials:credentials});
 const {server}=createApp({store,browserScanner:scanner});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${server.address().port}`;
 const post=(action,body)=>fetch(base+'/api/browser/captcha/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 try{
  assert.equal(credentials.status().keyConfigured,false);let result=await post('key',{apiKey:fixtureKey});assert.equal(result.status,200);assert.equal((await result.json()).captcha.keyConfigured,true);
  assert.equal(JSON.parse(readFileSync(path,'utf8')).apiKey,fixtureKey);if(process.platform!=='win32')assert.equal(statSync(path).mode&0o777,0o600);
  assert.equal((await fetch(base+'/api/accounts').then(r=>r.text())).includes(fixtureKey),false);
  const env=createCaptchaCredentials(path,{environment:{SADCAPTCHA_API_KEY:'environment-fixture'}});assert.equal(env.get(),'environment-fixture');assert.equal(env.status().keySource,'environment');
  result=await post('mode',{mode:'sadcaptcha'});assert.equal((await result.json()).captcha.mode,'sadcaptcha');
  result=await post('clear-key',{});assert.equal((await result.json()).captcha.keyConfigured,false);assert.equal(store.list().length,0);
 }finally{await new Promise(resolve=>server.close(resolve));store.close();rmSync(directory,{recursive:true,force:true});}
});

for(const [type,modern] of [['rotate',false],['rotate',true],['puzzle',false],['puzzle',true]])test(`SadCaptcha ${type} ${modern?'v2':'v1'} integration captures images, drags the real Chrome slider and resumes profile reading with mocked service`,{skip:!findBrowser()},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'sadcaptcha-browser-'));const credentials=createCaptchaCredentials(join(directory,'key.json'),{environment:{}});credentials.save(fixtureKey);
 let apiCalls=0;const solver=createSadCaptchaSolver({getKey:credentials.get,fetcher:async(url,options)=>{
  apiCalls++;const data=JSON.parse(options.body);assert.equal(Object.keys(data).length,2);assert.ok(Object.values(data).every(value=>Buffer.from(value,'base64').toString().includes('<svg')));
  return new Response(JSON.stringify(type==='rotate'?{angle:90}:{slideXProportion:0.5}));
 }});
 const scanner=createBrowserScanner({dataDir:join(directory,'browser'),headless:true,settleMs:50,captchaCredentials:credentials,sadCaptchaSolver:solver,pacer:{wait:async()=>{},cooldown:()=>{}},launchContext:async(dir,options)=>{
  const context=await chromium.launchPersistentContext(dir,{...options,chromiumSandbox:false,proxy:undefined});
  await context.route('https://www.tiktok.com/**',route=>route.request().url().includes('/api/user/detail/')?
   route.fulfill({contentType:'application/json',body:JSON.stringify({userInfo:{user:{uniqueId:'nhatnam031096',nickname:'Solver fixture'},stats:{followerCount:1234,heartCount:5678,videoCount:225}}})}):
   route.fulfill({contentType:'text/html',body:challengeHtml(type,{modern})}));return context;
 }});
 try{
  scanner.setCaptchaMode('sadcaptcha');const profile=await scanner.profile('nhatnam031096',{delayMs:0});assert.equal(profile.followers,1234);assert.equal(apiCalls,1);
  assert.equal(scanner.captchaStatus().lastAttempt.state,'cleared');assert.equal(scanner.captchaStatus().providerVerified,true);
 }finally{await scanner.close();rmSync(directory,{recursive:true,force:true});}
});

test('a service answer alone is not success and the same failed challenge is not charged repeatedly',{skip:!findBrowser()},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'sadcaptcha-rejected-'));let calls=0;
 const context=await chromium.launchPersistentContext(directory,{executablePath:findBrowser(),headless:true,chromiumSandbox:false});
 await context.route('https://www.tiktok.com/**',route=>route.fulfill({contentType:'text/html',body:challengeHtml('rotate',{accept:false})}));const page=context.pages()[0]||await context.newPage();
 const solver=createSadCaptchaSolver({getKey:()=>fixtureKey,verificationMs:500,fetcher:async()=>{calls++;return new Response('{"angle":90}');}});
 try{
  await page.goto('https://www.tiktok.com/@nhatnam031096');await assert.rejects(solver.solve(page),e=>e.code==='CAPTCHA_NOT_ACCEPTED');
  assert.equal(solver.status().providerVerified,false);assert.equal(await page.evaluate(()=>window.released),true);
  await assert.rejects(solver.solve(page),e=>e.code==='CAPTCHA_ALREADY_ATTEMPTED');assert.equal(calls,1);
 }finally{await context.close();rmSync(directory,{recursive:true,force:true});}
});
