import { createHash } from 'node:crypto';
import { ProfileError } from './tiktok.js';
import { findCaptchaChallenge, imageData, dragAnswer, waitForCaptchaClear, check } from './captcha-browser.js';

const fail=(code,message)=>new ProfileError(code,message);
const uncertain=()=>fail('CAPTCHA_LOW_CONFIDENCE','Ảnh chưa đủ rõ để giải cục bộ. Chưa đoán hoặc gửi ảnh tới dịch vụ; giữ tab để xác minh thủ công.');
const wrap=angle=>(angle%360+360)%360;
const delta=angle=>(angle+540)%360-180;
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function validate(image){
 if(!image||!Number.isInteger(image.width)||!Number.isInteger(image.height)||image.width<8||image.height<8||image.width>512||image.height>512||image.data?.length!==image.width*image.height*4)throw fail('CAPTCHA_IMAGE_INVALID','Kích thước ảnh cục bộ không hợp lệ.');
}
function sample(image,x,y){
 const x0=Math.max(0,Math.min(image.width-2,Math.floor(x))),y0=Math.max(0,Math.min(image.height-2,Math.floor(y)));
 const dx=Math.max(0,Math.min(1,x-x0)),dy=Math.max(0,Math.min(1,y-y0));const result=[0,0,0,0];
 for(let row=0;row<2;row++)for(let col=0;col<2;col++){
  const weight=(col?dx:1-dx)*(row?dy:1-dy),offset=((y0+row)*image.width+x0+col)*4;
  for(let c=0;c<4;c++)result[c]+=image.data[offset+c]*weight;
 }return result;
}
function ring(image,radius,direction){
 const output=new Float64Array(720*3);let accepted=0;
 for(let i=0;i<720;i++){
  const theta=i*Math.PI/360;const rgb=[0,0,0];let valid=0;
  for(const band of [1.5,3,4.5]){
   const r=radius+direction*band;
   const pixel=sample(image,(image.width-1)/2+r*Math.cos(theta),(image.height-1)/2+r*Math.sin(theta));
   if(pixel[3]<220)continue;
   for(let c=0;c<3;c++)rgb[c]+=pixel[c];valid++;
  }
  if(valid<2)continue;accepted++;for(let c=0;c<3;c++)output[i*3+c]=rgb[c]/valid;
 }
 if(accepted<710)throw uncertain();return output;
}

// Compare the color signal on both sides of the circular seam. This estimates
// relative image rotation; the actual slider direction/speed is measured in-page.
export function estimateRotation(outer,inner,{radiusRatio}={}){
 validate(outer);validate(inner);
 if(!(radiusRatio>0.2&&radiusRatio<0.85)||Math.abs(outer.width/outer.height-1)>.08||Math.abs(inner.width/inner.height-1)>.08)throw uncertain();
 const a=ring(outer,outer.width*radiusRatio/2,1),b=ring(inner,inner.width/2,-1),means=[0,0,0,0,0,0];
 for(let i=0;i<720;i++)for(let c=0;c<3;c++){means[c]+=a[i*3+c]/720;means[c+3]+=b[i*3+c]/720;}
 let va=0,vb=0;for(let i=0;i<720;i++)for(let c=0;c<3;c++){va+=(a[i*3+c]-means[c])**2;vb+=(b[i*3+c]-means[c+3])**2;}
 if(Math.min(va,vb)/(720*3)<64)throw uncertain();
 const candidates=[];
 for(let shift=0;shift<720;shift++){
  let error=0,dot=0;
  for(let i=0;i<720;i++)for(let c=0;c<3;c++){
   const x=a[i*3+c]-means[c],y=b[((i-shift+720)%720)*3+c]-means[c+3];error+=(x-y)**2;dot+=x*y;
  }
  candidates.push({angle:shift/2,score:error/(va+vb),correlation:dot/Math.sqrt(va*vb)});
 }
 candidates.sort((x,y)=>x.score-y.score);const best=candidates[0],other=candidates.find(item=>Math.abs(delta(item.angle-best.angle))>=12);
 const margin=(other.score-best.score)/Math.max(.02,other.score);
 if(best.score>.45||best.correlation<.72||margin<.15)throw uncertain();
 return {angle:best.angle,confidence:Math.min(best.correlation,margin),method:'circular-seam'};
}

// Match the textured, opaque interior of a puzzle piece along its visible row.
// Normalized correlation tolerates a darker placeholder, but repeated/flat
// textures are rejected instead of producing an arbitrary coordinate.
export function estimatePuzzle(background,piece,{yOffset=0}={}){
 validate(background);validate(piece);
 if(piece.width>=background.width||piece.height>background.height||!Number.isFinite(yOffset))throw uncertain();
 const gray=(image,x,y)=>{const i=(y*image.width+x)*4;return .299*image.data[i]+.587*image.data[i+1]+.114*image.data[i+2];};
 const points=[];
 for(let y=2;y<piece.height-2;y+=2)for(let x=2;x<piece.width-2;x+=2){
  if([[0,0],[-2,0],[2,0],[0,-2],[0,2]].every(([dx,dy])=>piece.data[((y+dy)*piece.width+x+dx)*4+3]>230))points.push([x,y,gray(piece,x,y)]);
 }
 if(points.length<40)throw uncertain();
 const mean=points.reduce((sum,p)=>sum+p[2],0)/points.length;let variance=0;for(const point of points){point[2]-=mean;variance+=point[2]**2;}
 if(variance/points.length<64)throw uncertain();
 const candidates=[];
 const row=Math.round(yOffset),minY=Math.max(0,row-2),maxY=Math.min(background.height-piece.height,row+2);
 for(let x=0;x<=background.width-piece.width;x++)for(let y=minY;y<=maxY;y++){
  let sum=0,sum2=0,dot=0,valid=true;
  for(const [px,py,value] of points){if(background.data[((y+py)*background.width+x+px)*4+3]<230){valid=false;break;}const b=gray(background,x+px,y+py);sum+=b;sum2+=b*b;dot+=value*b;}
  const vb=sum2-sum*sum/points.length;if(!valid||vb<=0)continue;
  candidates.push({x,y,correlation:dot/Math.sqrt(variance*vb)});
 }
 candidates.sort((a,b)=>b.correlation-a.correlation);const best=candidates[0];if(!best)throw uncertain();
 const other=candidates.find(item=>Math.abs(item.x-best.x)>Math.max(8,piece.width/3));
 const margin=other?best.correlation-other.correlation:0;
 if(best.correlation<.8||margin<.07)throw uncertain();
 return {slideXProportion:best.x/background.width,confidence:best.correlation,margin,method:'piece-texture'};
}

async function decode(page,base64,width){
 const value=await page.evaluate(async({base64,width})=>{
  const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));const bitmap=await createImageBitmap(new Blob([bytes]));
  try{
   if(bitmap.width>4096||bitmap.height>4096||bitmap.width*bitmap.height>4_000_000)throw new Error('large');
   const w=Math.max(8,Math.min(320,Math.round(width||bitmap.width))),h=Math.round(bitmap.height*w/bitmap.width);if(h<8||h>512)throw new Error('shape');
   const canvas=new OffscreenCanvas(w,h),ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(bitmap,0,0,w,h);const pixels=ctx.getImageData(0,0,w,h).data;
   let binary='';for(let i=0;i<pixels.length;i+=32768)binary+=String.fromCharCode(...pixels.subarray(i,i+32768));return {width:w,height:h,data:btoa(binary)};
  }finally{bitmap.close();}
 },{base64,width});return {...value,data:Buffer.from(value.data,'base64')};
}
async function rotation(locator){return locator.evaluate(image=>{
 let result=0;
 for(let node=image;node&&node.nodeType===1;node=node.parentElement){
  const style=getComputedStyle(node);if(style.transform!=='none'){const m=new DOMMatrixReadOnly(style.transform);if(!m.is2D)throw new Error('3d');result+=Math.atan2(m.b,m.a)*180/Math.PI;}
  if(style.rotate&&style.rotate!=='none'){
   const match=style.rotate.match(/^(-?[\d.]+)(deg|rad|turn)$/);if(!match)throw new Error('rotation');result+=Number(match[1])*(match[2]==='rad'?180/Math.PI:match[2]==='turn'?360:1);
  }
 }return result;
});}
async function dragRotation(page,challenge,answer,{signal}={}){
 const thumb=await challenge.thumb.boundingBox(),track=await challenge.track.boundingBox();
 if(!thumb||!track||track.width<=thumb.width||track.width>2000)throw fail('CAPTCHA_LAYOUT_CHANGED','Không đọc được thanh trượt.');
 const travel=track.width-thumb.width,startX=thumb.x+thumb.width/2,y=thumb.y+thumb.height/2;
 const before=await Promise.all([rotation(challenge.second),rotation(challenge.first)]);let down=false;
 try{
  check(signal);await page.mouse.move(startX,y);await page.mouse.down();down=true;
  const initialFraction=(thumb.x-track.x)/travel;
  const probe=(initialFraction<.5?1:-1)*Math.min(12,travel*.04);await page.mouse.move(startX+probe,y,{steps:4});await pause(120);check(signal);
  const after=await Promise.all([rotation(challenge.second),rotation(challenge.first)]);
  const moved=await challenge.thumb.boundingBox();const actualFraction=moved?(moved.x-thumb.x)/travel:0;
  if(Math.abs(actualFraction)<.005)throw fail('CAPTCHA_LAYOUT_CHANGED','Thanh trượt không di chuyển trong bước đo.');
  const rate=(delta(after[0]-before[0])-delta(after[1]-before[1]))/actualFraction;
  if(Math.abs(rate)<90||Math.abs(rate)>1600)throw fail('CAPTCHA_LAYOUT_CHANGED','Không đo được chiều/tốc độ xoay của thanh trượt. Không đoán tọa độ.');
  const needed=wrap(answer.angle-(before[0]-before[1])),solutions=[];
  for(let turns=-5;turns<=5;turns++){const fraction=(needed+360*turns)/rate;if(initialFraction+fraction>=0&&initialFraction+fraction<=1)solutions.push(fraction);}
  if(!solutions.length)throw fail('CAPTCHA_LAYOUT_CHANGED','Góc khớp ảnh nằm ngoài hành trình thanh trượt.');
  const fraction=solutions.sort((a,b)=>Math.abs(a)-Math.abs(b))[0];const targetX=startX+fraction*travel;
  for(let i=1;i<=20;i++){check(signal);await page.mouse.move(startX+probe+(targetX-startX-probe)*i/20,y);await pause(15);}
 }finally{if(down)await page.mouse.up().catch(()=>{});}
}

export function createLocalCaptchaSolver({verificationMs=7000}={}){
 const active=new WeakMap(),seen=new Set();let lastAttempt=null,providerVerified=false;
 async function run(page,{signal,onProgress=()=>{}}={}){
  providerVerified=false;lastAttempt={state:'analyzing',at:new Date().toISOString(),requestSent:false,provider:'local'};
  try{
   check(signal);const challenge=await findCaptchaChallenge(page);lastAttempt.type=challenge.type;
   const images=await Promise.all([imageData(challenge.first),imageData(challenge.second)]);check(signal);
   const fingerprint=createHash('sha256').update(challenge.type+images.map(i=>i.base64).join(':')).digest('hex');
   if(seen.has(fingerprint))throw fail('CAPTCHA_ALREADY_ATTEMPTED','Ảnh này đã được thử cục bộ. Giữ tab để xác minh hoặc làm mới CAPTCHA trước khi thử lại.');
   onProgress('Đang so khớp ảnh ngay trên máy; không dùng API key hoặc gửi ảnh tới dịch vụ giải.');
   const sizes=await Promise.all([challenge.first.evaluate(el=>({width:el.clientWidth,height:el.clientHeight})),challenge.second.evaluate(el=>({width:el.clientWidth,height:el.clientHeight}))]);
   if(!sizes[0].width||!sizes[1].width)throw fail('CAPTCHA_LAYOUT_CHANGED','Ảnh CAPTCHA chưa tải xong.');
   const first=await decode(page,images[0].base64,Math.min(320,sizes[0].width*2));
   const second=await decode(page,images[1].base64,first.width*sizes[1].width/sizes[0].width);
   let answer;
   if(challenge.type==='rotate')answer=estimateRotation(first,second,{radiusRatio:sizes[1].width/sizes[0].width});
   else{const a=await challenge.first.boundingBox(),b=await challenge.second.boundingBox();answer=estimatePuzzle(first,second,{yOffset:(b.y-a.y)*first.height/a.height});}
   check(signal);const sources=await Promise.all([challenge.first.evaluate(el=>el.currentSrc||el.src),challenge.second.evaluate(el=>el.currentSrc||el.src)]);
   if(sources.some((source,i)=>source!==images[i].source))throw fail('CAPTCHA_CHANGED','TikTok đã đổi ảnh; không kéo theo ảnh cũ.');
   seen.add(fingerprint);if(seen.size>200)seen.delete(seen.values().next().value);
   lastAttempt={...lastAttempt,state:'applying',confidence:answer.confidence,method:answer.method};onProgress('Đã tìm được vị trí khớp ảnh. Đang kéo và chờ TikTok xác nhận.');
   if(challenge.type==='rotate')await dragRotation(page,challenge,answer,{signal});else await dragAnswer(page,challenge,answer,{signal});
   await waitForCaptchaClear(page,{signal,timeoutMs:verificationMs});providerVerified=true;lastAttempt.state='cleared';return {state:'cleared',type:challenge.type,requestSent:false,provider:'local'};
  }catch(error){
   const safe=error instanceof ProfileError?error:page.isClosed()?fail('BROWSER_CLOSED','Tab TikTok đã đóng khi giải cục bộ.'):fail('CAPTCHA_LOCAL_ERROR','Không đọc hoặc xử lý được ảnh CAPTCHA trên máy. Giữ tab để xác minh thủ công.');
   lastAttempt={...lastAttempt,state:'failed',code:safe.code,message:safe.message};throw safe;
  }
 }
 return {status:()=>({provider:'local',requiresKey:false,providerVerified,lastAttempt}),solve(page,options){if(active.has(page))return active.get(page);const task=run(page,options).finally(()=>active.delete(page));active.set(page,task);return task;}};
}
