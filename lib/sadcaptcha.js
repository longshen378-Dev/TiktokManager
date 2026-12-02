import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { ProfileError } from './tiktok.js';

// API contract and TikTok DOM identifiers studied at gbiz123/tiktok-captcha-solver
// revision 52a2b51b9c8fc5a2bb69fa854b72ffaf27f53add. Independent Node.js adapter.
export const SADCAPTCHA_ORIGIN='https://www.sadcaptcha.com';
const fail=(code,message)=>new ProfileError(code,message);
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const check=signal=>{if(signal?.aborted)throw fail('SCAN_CANCELLED','Đã dừng giải CAPTCHA.');};

export function createCaptchaCredentials(path,{environment=process.env}={}){
  const envKey=()=>environment.TIKTOK_SADCAPTCHA_API_KEY||environment.SADCAPTCHA_API_KEY||'';
  const localKey=()=>{try{const value=JSON.parse(readFileSync(path,'utf8')).apiKey;return typeof value==='string'?value:'';}catch{return '';}};
  return {
    get:()=>String(envKey()||localKey()).trim(),
    status:()=>({keyConfigured:Boolean(envKey()||localKey()),keySource:envKey()?'environment':localKey()?'local':null}),
    save(apiKey){
      if(typeof apiKey!=='string'||!apiKey.trim()||apiKey.length>512||/[\r\n\x00]/.test(apiKey))throw fail('BAD_REQUEST','API key cần là chuỗi không rỗng, tối đa 512 ký tự.');
      mkdirSync(dirname(path),{recursive:true});writeFileSync(path+'.tmp',JSON.stringify({apiKey:apiKey.trim()}),{mode:0o600});renameSync(path+'.tmp',path);
      return this.status();
    },
    clear(){rmSync(path,{force:true});return this.status();},
  };
}

export function createSadCaptchaClient({getKey,fetcher=fetch,timeoutMs=30_000}={}){
  return {async solve(type,images,{signal,onRequest}={}){
    const key=getKey?.();
    if(!key)throw fail('CAPTCHA_KEY_REQUIRED','Chưa có API key SadCaptcha. Nhập khóa trong mục CAPTCHA trên máy chạy công cụ.');
    const fields=type==='rotate'?['outerImageB64','innerImageB64']:type==='puzzle'?['puzzleImageB64','pieceImageB64']:null;
    if(!fields)throw fail('CAPTCHA_UNSUPPORTED','Bản tích hợp thử hiện hỗ trợ CAPTCHA xoay và kéo ghép hình.');
    if(fields.some(field=>typeof images[field]!=='string'||!images[field].length||images[field].length>2_800_000))throw fail('CAPTCHA_IMAGE_INVALID','Ảnh CAPTCHA không hợp lệ hoặc vượt giới hạn kích thước.');
    check(signal);
    const url=new URL('/api/v1/'+type,SADCAPTCHA_ORIGIN);url.searchParams.set('licenseKey',key);
    onRequest?.();
    let response;
    try{response=await fetcher(url.href,{method:'POST',redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs),headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(fields.map(field=>[field,images[field]])))});}
    catch{check(signal);throw fail('CAPTCHA_NETWORK_ERROR','Không kết nối được SadCaptcha hoặc yêu cầu đã hết thời gian. Kiểm tra quyền mạng; khóa không được ghi vào lỗi.');}
    if(!response.ok){
      await response.body?.cancel().catch(()=>{});
      if(response.status===402)throw fail('CAPTCHA_NO_CREDIT','SadCaptcha báo tài khoản không đủ lượt/số dư.');
      if([401,403].includes(response.status))throw fail('CAPTCHA_ACCESS_DENIED','SadCaptcha hoặc proxy từ chối truy cập. Kiểm tra API key, tài khoản và quyền mạng.');
      if(response.status===429)throw fail('CAPTCHA_RATE_LIMITED','SadCaptcha báo giới hạn yêu cầu. Đã dừng, không tự gửi lại.');
      throw fail('CAPTCHA_SERVICE_ERROR',`SadCaptcha trả HTTP ${response.status}. Đã dừng, không tự gửi lại.`);
    }
    let raw='';
    try{
      const reader=response.body.getReader();let size=0;const parts=[];
      try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>65536)throw new Error('large');parts.push(value);}}finally{await reader.cancel().catch(()=>{});}
      raw=Buffer.concat(parts).toString('utf8');const data=JSON.parse(raw);const value=type==='rotate'?data.angle:data.slideXProportion;
      if(typeof value!=='number'||!Number.isFinite(value)||value<0||value>(type==='rotate'?360:1))throw new Error('invalid');
      return type==='rotate'?{angle:value}:{slideXProportion:value};
    }catch{check(signal);throw fail('CAPTCHA_BAD_RESPONSE','SadCaptcha chưa trả đáp án hợp lệ. Không áp dụng tọa độ và không tự gửi lại.');}
  }};
}

async function visible(scope,selector){for(const item of await scope.locator(selector).all())if(await item.isVisible())return item;return null;}
export async function findSadCaptchaChallenge(page){
  if(!/^https:\/\/(?:www\.)?tiktok\.com\//.test(page.url()))throw fail('CAPTCHA_PAGE_INVALID','Chỉ thử giải trên tab TikTok của công cụ.');
  for(const frame of page.frames()){
    const root=await visible(frame,'.captcha-verify-container, .captcha-disable-scroll, .captcha_verify_container, #captcha_container');if(!root)continue;
    let inner=await visible(root,'[data-testid="whirl-inner-img"], img.cap-absolute');
    let outer=await visible(root,'[data-testid="whirl-outer-img"]');
    if(inner&&!outer)for(const image of await root.locator('img').all()){
      if(await image.isVisible()&&(await image.boundingBox())?.width>(await inner.boundingBox())?.width){outer=image;break;}
    }
    const puzzle=await visible(root,'#captcha-verify-image');
    const piece=await visible(root,'img.captcha_verify_img_slide, .cap-absolute img[draggable="false"]');
    const type=inner&&outer?'rotate':puzzle&&piece?'puzzle':null;if(!type)continue;
    const button=await visible(root,'.secsdk-captcha-drag-icon, [role="slider"]');if(!button)continue;
    const parent=button.locator('xpath=ancestor::*[@draggable="true"][1]');const thumb=await parent.count()?parent:button;
    let track=await visible(root,'.captcha_verify_slide--slidebar');
    if(!track){const ancestor=thumb.locator('xpath=ancestor::*[contains(@class,"cap-rounded-full")][1]');if(await ancestor.count())track=ancestor;}
    if(!track)continue;
    return {type,root,thumb,track,first:type==='rotate'?outer:puzzle,second:type==='rotate'?inner:piece};
  }
  throw fail('CAPTCHA_UNSUPPORTED','Chưa nhận diện được CAPTCHA xoay/kéo hoặc bố cục đã đổi. Giữ tab để xác minh thủ công.');
}

async function imageData(locator){
  return locator.evaluate(async image=>{
    const source=image.currentSrc||image.src;if(!source)throw new Error('missing');
    const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),10000);
    try{
      const response=await fetch(source,{signal:controller.signal,credentials:'omit',cache:'force-cache'});if(!response.ok)throw new Error('image');
      const reader=response.body.getReader();const chunks=[];let size=0;
      try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>2_000_000)throw new Error('large');chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}
      let binary='';for(const chunk of chunks)for(let index=0;index<chunk.length;index+=32768)binary+=String.fromCharCode(...chunk.subarray(index,index+32768));
      return {source,base64:btoa(binary)};
    }finally{clearTimeout(timer);}
  });
}

async function dragAnswer(page,challenge,answer,{signal}={}){
  const thumb=await challenge.thumb.boundingBox(),track=await challenge.track.boundingBox();
  if(!thumb||!track||thumb.width<=0||track.width<=thumb.width||track.width>2000)throw fail('CAPTCHA_LAYOUT_CHANGED','Không đọc được kích thước thanh trượt. Không kéo khi tọa độ chưa hợp lệ.');
  const startX=thumb.x+thumb.width/2,y=thumb.y+thumb.height/2,travel=track.width-thumb.width;
  let targetX,targetPieceX;
  if(challenge.type==='rotate')targetX=track.x+thumb.width/2+travel*answer.angle/360;
  else{
    const image=await challenge.first.boundingBox(),piece=await challenge.second.boundingBox();
    if(!image||!piece||image.width<=piece.width)throw fail('CAPTCHA_LAYOUT_CHANGED','Không đọc được vị trí mảnh ghép.');
    targetPieceX=image.x+answer.slideXProportion*image.width;
    if(targetPieceX>image.x+image.width-piece.width+3)throw fail('CAPTCHA_BAD_RESPONSE','Vị trí mảnh ghép trả về nằm ngoài ảnh.');
    targetX=track.x+thumb.width/2+travel*((targetPieceX-image.x)/(image.width-piece.width));
  }
  let down=false;
  try{
    check(signal);await page.mouse.move(startX,y);await page.mouse.down();down=true;
    for(let step=1;step<=20;step++){check(signal);await page.mouse.move(startX+(targetX-startX)*step/20,y);await pause(15);}
    if(challenge.type==='puzzle'){
      // Compare the piece's actual position, since newer UIs scale its movement differently.
      let low=track.x+thumb.width/2,high=track.x+track.width-thumb.width/2;
      for(let step=0;step<8;step++){
        check(signal);const piece=await challenge.second.boundingBox();if(!piece||Math.abs(piece.x-targetPieceX)<=2)break;
        if(piece.x<targetPieceX)low=targetX;else high=targetX;
        targetX=(low+high)/2;await page.mouse.move(targetX,y);await pause(30);
      }
    }
  }finally{if(down)await page.mouse.up().catch(()=>{});}
}

export function createSadCaptchaSolver({getKey,fetcher=fetch,timeoutMs=30000,verificationMs=7000}={}){
  const client=createSadCaptchaClient({getKey,fetcher,timeoutMs});const active=new WeakMap(),seen=new Set();let lastAttempt=null,providerVerified=false;
  const status=()=>({provider:'sadcaptcha',keyConfigured:Boolean(getKey?.()),providerVerified,lastAttempt});
  async function run(page,{signal,onProgress=()=>{}}={}){
    providerVerified=false;
    lastAttempt={state:'starting',at:new Date().toISOString(),requestSent:false};
    try{
      if(!getKey?.())throw fail('CAPTCHA_KEY_REQUIRED','Chưa có API key SadCaptcha. Nhập khóa trong mục CAPTCHA trên máy chạy công cụ.');
      check(signal);const challenge=await findSadCaptchaChallenge(page);lastAttempt.type=challenge.type;
      let images;
      try{images=await Promise.all([imageData(challenge.first),imageData(challenge.second)]);}catch{check(signal);throw fail('CAPTCHA_IMAGE_UNAVAILABLE','Không đọc được ảnh gốc CAPTCHA. Chưa gửi yêu cầu tính phí; giữ tab để xác minh.');}
      const fingerprint=createHash('sha256').update(challenge.type+images.map(image=>image.base64).join(':')).digest('hex');
      if(seen.has(fingerprint))throw fail('CAPTCHA_ALREADY_ATTEMPTED','Ảnh CAPTCHA này đã được thử. Làm mới CAPTCHA trong tab trước khi thử lại; công cụ không tự gửi lặp để tránh dùng thêm lượt giải.');
      const payload=challenge.type==='rotate'?{outerImageB64:images[0].base64,innerImageB64:images[1].base64}:{puzzleImageB64:images[0].base64,pieceImageB64:images[1].base64};
      lastAttempt.state='requesting';
      const answer=await client.solve(challenge.type,payload,{signal,onRequest:()=>{
        seen.add(fingerprint);if(seen.size>200)seen.delete(seen.values().next().value);
        lastAttempt.requestSent=true;onProgress('Đang gửi hai ảnh CAPTCHA tới SadCaptcha; yêu cầu có thể dùng lượt giải dịch vụ.');
      }});check(signal);
      const sources=await Promise.all([challenge.first.evaluate(image=>image.currentSrc||image.src),challenge.second.evaluate(image=>image.currentSrc||image.src)]);
      if(sources.some((source,index)=>source!==images[index].source))throw fail('CAPTCHA_CHANGED','TikTok đã đổi ảnh CAPTCHA. Không áp dụng đáp án của ảnh cũ.');
      lastAttempt.state='applying';onProgress('Đã nhận đáp án; đang kéo thanh trượt và chờ TikTok xác nhận.');
      await dragAnswer(page,challenge,answer,{signal});
      const deadline=Date.now()+verificationMs;let absent=0;
      while(Date.now()<deadline){
        check(signal);if(page.isClosed())throw fail('BROWSER_CLOSED','Tab TikTok đã bị đóng trong khi xác minh.');
        const visible=await challenge.root.isVisible();absent=visible?0:absent+1;
        if(absent>=3){providerVerified=true;lastAttempt.state='cleared';return {state:'cleared',type:challenge.type,requestSent:true};}
        await pause(200);
      }
      throw fail('CAPTCHA_NOT_ACCEPTED','Đã áp dụng đáp án nhưng TikTok chưa bỏ CAPTCHA. Không kết luận thành công và không tự gửi lại.');
    }catch(error){
      const safe=error instanceof ProfileError?error:page.isClosed()?fail('BROWSER_CLOSED','Tab TikTok đã bị đóng trong khi giải CAPTCHA.'):fail('CAPTCHA_SOLVE_ERROR','Không hoàn tất giải CAPTCHA. Giữ tab để kiểm tra; không tự gửi lại.');
      lastAttempt={...lastAttempt,state:'failed',code:safe.code,message:safe.message};throw safe;
    }
  }
  return {status,solve(page,options){if(active.has(page))return active.get(page);const task=run(page,options).finally(()=>active.delete(page));active.set(page,task);return task;}};
}
