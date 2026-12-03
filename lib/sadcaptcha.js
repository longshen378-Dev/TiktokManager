import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { ProfileError } from './tiktok.js';
import { findCaptchaChallenge, imageData, dragAnswer, waitForCaptchaClear } from './captcha-browser.js';
export { findCaptchaChallenge as findSadCaptchaChallenge } from './captcha-browser.js';

// API contract and TikTok DOM identifiers studied at gbiz123/tiktok-captcha-solver
// revision 52a2b51b9c8fc5a2bb69fa854b72ffaf27f53add. Independent Node.js adapter.
export const SADCAPTCHA_ORIGIN='https://www.sadcaptcha.com';
const fail=(code,message)=>new ProfileError(code,message);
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


export function createSadCaptchaSolver({getKey,fetcher=fetch,timeoutMs=30000,verificationMs=7000}={}){
  const client=createSadCaptchaClient({getKey,fetcher,timeoutMs});const active=new WeakMap(),seen=new Set();let lastAttempt=null,providerVerified=false;
  const status=()=>({provider:'sadcaptcha',keyConfigured:Boolean(getKey?.()),providerVerified,lastAttempt});
  async function run(page,{signal,onProgress=()=>{}}={}){
    providerVerified=false;
    lastAttempt={state:'starting',at:new Date().toISOString(),requestSent:false};
    try{
      if(!getKey?.())throw fail('CAPTCHA_KEY_REQUIRED','Chưa có API key SadCaptcha. Nhập khóa trong mục CAPTCHA trên máy chạy công cụ.');
      check(signal);const challenge=await findCaptchaChallenge(page);lastAttempt.type=challenge.type;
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
      await waitForCaptchaClear(page,{signal,timeoutMs:verificationMs});
      providerVerified=true;lastAttempt.state='cleared';return {state:'cleared',type:challenge.type,requestSent:true};
    }catch(error){
      const safe=error instanceof ProfileError?error:page.isClosed()?fail('BROWSER_CLOSED','Tab TikTok đã bị đóng trong khi giải CAPTCHA.'):fail('CAPTCHA_SOLVE_ERROR','Không hoàn tất giải CAPTCHA. Giữ tab để kiểm tra; không tự gửi lại.');
      lastAttempt={...lastAttempt,state:'failed',code:safe.code,message:safe.message};throw safe;
    }
  }
  return {status,solve(page,options){if(active.has(page))return active.get(page);const task=run(page,options).finally(()=>active.delete(page));active.set(page,task);return task;}};
}
