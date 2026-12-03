import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { estimateRotation,estimatePuzzle,createLocalCaptchaSolver } from '../lib/local-captcha.js';
import { createBrowserScanner,findBrowser } from '../lib/browser-scanner.js';

function image(width,height,pixel){
 const data=new Uint8ClampedArray(width*height*4);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++)data.set(pixel(x,y),(y*width+x)*4);
 return {width,height,data};
}
function rotationImages(angle,{repeated=false}={}){
 const color=t=>repeated?[128+80*Math.sin(4*t),128+70*Math.cos(4*t),100,255]:[125+55*Math.sin(3*t)+30*Math.cos(7*t),130+65*Math.cos(2*t)+20*Math.sin(9*t),125+70*Math.sin(t+.8)+20*Math.cos(5*t),255];
 return {outer:image(240,240,(x,y)=>color(Math.atan2(y-119.5,x-119.5))),inner:image(144,144,(x,y)=>color(Math.atan2(y-71.5,x-71.5)+angle*Math.PI/180))};
}
function puzzleImages({targetX=176,targetY=42,darken=false}={}){
 const background=image(320,180,(x,y)=>{const detail=30*Math.sin(x*y*.021)+25*Math.cos(x*x*.016+y*y*.013);return [125+30*Math.sin(x*.13+y*.17)+detail,130+35*Math.cos(x*.21-y*.09)+detail,120+40*Math.sin(x*.07+y*.28)+detail,255];});
 const piece=image(50,50,(x,y)=>{const p=Array.from(background.data.slice(((y+targetY)*320+x+targetX)*4,((y+targetY)*320+x+targetX)*4+4));if((x-25)**2+(y-25)**2>24**2)p[3]=0;return p;});
 if(darken)for(let y=0;y<50;y++)for(let x=0;x<50;x++)if(piece.data[(y*50+x)*4+3])for(let c=0;c<3;c++){const i=((y+targetY)*320+x+targetX)*4+c;background.data[i]=background.data[i]*.6+20;}
 return {background,piece};
}

test('free rotation estimator recovers distinct relative angles and rejects flat/repeated/invalid images',()=>{
 for(const angle of [0,31,123.5,274,359]){
  const {outer,inner}=rotationImages(angle);const result=estimateRotation(outer,inner,{radiusRatio:.6});
  assert.ok(Math.abs((result.angle-angle+540)%360-180)<=1,`${angle}: ${result.angle}`);
 }
 const flat=image(120,120,()=>[125,125,125,255]);assert.throws(()=>estimateRotation(flat,flat,{radiusRatio:.6}),e=>e.code==='CAPTCHA_LOW_CONFIDENCE');
 const repeated=rotationImages(76,{repeated:true});assert.throws(()=>estimateRotation(repeated.outer,repeated.inner,{radiusRatio:.6}),e=>e.code==='CAPTCHA_LOW_CONFIDENCE');
 assert.throws(()=>estimateRotation({},flat,{radiusRatio:.6}),e=>e.code==='CAPTCHA_IMAGE_INVALID');
});

test('free puzzle estimator locates transparent pieces including a darkened target and refuses flat/ambiguous texture',()=>{
 for(const darken of [false,true]){
  const {background,piece}=puzzleImages({darken});const result=estimatePuzzle(background,piece,{yOffset:42});assert.equal(Math.round(result.slideXProportion*320),176);
 }
 const flat=image(120,120,()=>[125,125,125,255]),piece=image(40,40,()=>[125,125,125,255]);
 assert.throws(()=>estimatePuzzle(flat,piece),e=>e.code==='CAPTCHA_LOW_CONFIDENCE');
 const repeated=image(200,80,(x,y)=>[128+70*Math.sin(x*Math.PI/10+y*.2),128,128,255]);
 const small=image(40,40,(x,y)=>Array.from(repeated.data.slice((y*200+x)*4,(y*200+x)*4+4)));
 assert.throws(()=>estimatePuzzle(repeated,small),e=>e.code==='CAPTCHA_LOW_CONFIDENCE');
});

async function dataUrl(page,value){return page.evaluate(({width,height,data})=>{
 const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;canvas.getContext('2d').putImageData(new ImageData(Uint8ClampedArray.from(data),width,height),0,0);return canvas.toDataURL();
},{...value,data:Array.from(value.data)});}
function html({type,first,second,accept=true,counter=false,modern=false}){
 const initial=(type==='rotate'&&counter)?0.62:0;
 const images=type==='rotate'?`<img id="outer" ${modern?'':'data-testid="whirl-outer-img"'} src="${first}" style="width:240px;height:240px"><img id="inner" ${modern?'class="cap-absolute"':'data-testid="whirl-inner-img"'} src="${second}" style="position:absolute;left:48px;top:48px;width:144px;height:144px">`:
 `<img id="captcha-verify-image" src="${first}" style="width:320px;height:180px"><div id="piece" class="${modern?'cap-absolute':'piece-container'}" style="position:absolute;left:0;top:42px"><img class="${modern?'':'captcha_verify_img_slide'}" draggable="false" src="${second}" style="width:50px;height:50px"></div>`;
 return `<html><body><div class="captcha-verify-container" style="position:relative;width:360px;height:330px"><div style="position:relative;height:250px">${images}</div><div class="${modern?'cap-rounded-full':'captcha_verify_slide--slidebar'}" id="track" style="position:relative;width:300px;height:40px"><div draggable="true" id="thumb" style="position:absolute;left:${initial*240}px;top:0;width:60px;height:40px"><button class="secsdk-captcha-drag-icon" style="width:60px;height:40px">→</button></div></div></div><script>
 let down=false,start=0,initialLeft=0;window.moves=0;window.releases=0;
 const thumb=document.querySelector('#thumb');${type==='rotate'?`document.querySelector('#inner').style.transform='rotate(${initial*360}deg)';document.querySelector('#outer').style.transform='rotate(${counter?-initial*360:0}deg)';`:''}thumb.addEventListener('mousedown',e=>{e.preventDefault();down=true;start=e.clientX;initialLeft=parseFloat(thumb.style.left);});
 document.addEventListener('mousemove',e=>{if(!down)return;window.moves++;const left=Math.max(0,Math.min(240,initialLeft+e.clientX-start));thumb.style.left=left+'px';${type==='rotate'?`document.querySelector('#inner').style.transform='rotate('+(left/240*360)+'deg)';document.querySelector('#outer').style.transform='rotate('+(${counter?'-1':'0'}*left/240*360)+'deg)';`:"document.querySelector('#piece').style.left=(left*.92)+'px';"}});
 document.addEventListener('mouseup',()=>{if(!down)return;down=false;window.releases++;const position=${type==='rotate'?`parseFloat(thumb.style.left)/240*${counter?720:360}`:'parseFloat(document.querySelector("#piece").style.left)'};if(${accept}&&${type==='rotate'?'Math.abs((position-123.5+540)%360-180)':'Math.abs(position-176)'}<2.5){document.querySelector('.captcha-verify-container').remove();fetch('/api/user/detail/');}});
 </script></body></html>`;
}

for(const [type,modern,counter] of [['rotate',false,false],['rotate',true,true],['puzzle',false,false],['puzzle',true,false]])test(`free ${type} ${modern?'v2':'v1'} uses computed pixels, ${counter?'counter-rotating rings, ':''}real slider, and resumes profile with no solver API`,{skip:!findBrowser()},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'local-captcha-'));let serviceRequests=0,context;
 const scanner=createBrowserScanner({dataDir:directory,settingsPath:join(directory,'settings.json'),headless:true,settleMs:50,sadCaptchaSolver:{status:()=>({provider:'sadcaptcha',providerVerified:false}),solve:async()=>{serviceRequests++;throw new Error('Free mode must never invoke the paid solver');}},pacer:{wait:async()=>{},cooldown:()=>{}},launchContext:async(dir,options)=>{
  context=await chromium.launchPersistentContext(dir,{...options,chromiumSandbox:false,proxy:undefined});const scratch=context.pages()[0];
  const pixels=type==='rotate'?rotationImages(123.5):puzzleImages({darken:true});const first=await dataUrl(scratch,pixels.outer||pixels.background),second=await dataUrl(scratch,pixels.inner||pixels.piece);
  await context.route('**/*',route=>{
   const url=new URL(route.request().url());if(url.hostname!=='www.tiktok.com'){serviceRequests++;return route.abort();}
   return route.fulfill(url.pathname.includes('/api/user/detail/')?{contentType:'application/json',body:JSON.stringify({userInfo:{user:{uniqueId:'localfixture',nickname:'Local fixture'},stats:{followerCount:1234,heartCount:5678,videoCount:225}}})}:{contentType:'text/html',body:html({type,first,second,modern,counter})});
  });return context;
 }});
 try{
  scanner.setCaptchaMode('local');assert.equal(JSON.parse(readFileSync(join(directory,'settings.json'),'utf8')).captchaMode,'local');
  const profile=await scanner.profile('localfixture',{delayMs:0});assert.equal(profile.followers,1234);assert.equal(serviceRequests,0);
  const state=scanner.captchaStatus();assert.equal(state.provider,'local');assert.equal(state.providerVerified,true);assert.equal(state.lastAttempt.requestSent,false);assert.equal(state.lastAttempt.state,'cleared');
  assert.equal(await context.pages()[0].evaluate(()=>window.releases),1);
 }finally{await scanner.close();rmSync(directory,{recursive:true,force:true});}
});

test('free solver refuses low confidence before dragging, verifies page acceptance and never retries the same failed image',{skip:!findBrowser()},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'local-captcha-failure-'));const context=await chromium.launchPersistentContext(directory,{executablePath:findBrowser(),headless:true,chromiumSandbox:false});const page=context.pages()[0];
 const flat=image(240,240,()=>[128,128,128,255]);let first=await dataUrl(page,flat),second=first;
 const images=rotationImages(123.5);const goodFirst=await dataUrl(page,images.outer),goodSecond=await dataUrl(page,images.inner);
 await context.route('https://www.tiktok.com/**',route=>route.fulfill({contentType:'text/html',body:html({type:'rotate',first,second,accept:false})}));
 const solver=createLocalCaptchaSolver({verificationMs:500});
 try{
  await page.goto('https://www.tiktok.com/@localfixture');await assert.rejects(solver.solve(page),e=>e.code==='CAPTCHA_LOW_CONFIDENCE');assert.equal(await page.evaluate(()=>window.moves),0);
  first=goodFirst;second=goodSecond;await page.reload();
  const a=solver.solve(page),b=solver.solve(page);assert.equal(a,b);await assert.rejects(a,e=>e.code==='CAPTCHA_NOT_ACCEPTED');assert.equal(await page.evaluate(()=>window.releases),1);
  assert.equal(solver.status().providerVerified,false);assert.equal(solver.status().lastAttempt.requestSent,false);
  const moves=await page.evaluate(()=>window.moves);await assert.rejects(solver.solve(page,{signal:AbortSignal.abort()}),e=>e.code==='SCAN_CANCELLED');await assert.rejects(solver.solve(page),e=>e.code==='CAPTCHA_ALREADY_ATTEMPTED');assert.equal(await page.evaluate(()=>window.moves),moves);
 }finally{await context.close();rmSync(directory,{recursive:true,force:true});}
});
