import { chromium } from 'playwright-core';
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { parseUsername, ProfileError, extractProfile, extractProfileData, hasProfileCounters } from './tiktok.js';
import { parseVideoLink, extractVideo, extractChannelVideos, extractChannelVideoData } from './videos.js';
import { tiktokPacer, retryAfterMs, DEFAULT_DELAY_SECONDS } from './pacer.js';
import { createCaptchaCredentials, createSadCaptchaSolver } from './sadcaptcha.js';
import { createLocalCaptchaSolver } from './local-captcha.js';

export function findBrowser() {
  const paths = [process.env.TIKTOK_BROWSER_PATH,
    process.env.PROGRAMFILES && join(process.env.PROGRAMFILES,'Google/Chrome/Application/chrome.exe'),
    process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'],'Microsoft/Edge/Application/msedge.exe'),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA,'Google/Chrome/Application/chrome.exe'),
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium','/usr/bin/chromium-browser'];
  return paths.find(path => path && existsSync(path)) || null;
}
export function browserSandboxEnabled(platform = process.platform, root = process.getuid?.() === 0, containerOverride = process.env.TIKTOK_BROWSER_SANDBOX === '0') {
  return !(platform === 'linux' && (root || containerOverride));
}
const navigating=error=>/execution context was destroyed|cannot find context|page is navigating|frame was detached|most likely because of a navigation/i.test(error?.message||'');
export async function readBrowserDocument(page,{timeoutMs=8000}={}) {
  const deadline=Date.now()+timeoutMs;
  while(true){
    if(page.isClosed())throw new ProfileError('BROWSER_CLOSED','Cửa sổ TikTok đã bị đóng. Bấm cập nhật lại để mở phiên mới.');
    try{return await page.evaluate(()=>({html:document.documentElement?.outerHTML||'',text:document.body?.innerText||'',
      challenge:[...document.querySelectorAll('[class*="captcha-verify"], [id*="captcha-verify"], [class*="captcha_verify"], [id*="captcha_verify"], [id*="captcha_container"], [class*="secsdk-captcha"], [data-e2e="captcha"], iframe[src*="captcha"], iframe[src*="verify"]')].some(element=>{const box=element.getBoundingClientRect();const style=getComputedStyle(element);return box.width>0&&box.height>0&&style.visibility!=='hidden'&&style.display!=='none';}),
      links:[...document.querySelectorAll('a[href*="/video/"]')].map(element=>element.href)}));}
    catch(error){
      if(!navigating(error))throw error;
      if(Date.now()>=deadline)throw new ProfileError('BROWSER_NAVIGATION_ERROR','TikTok đang tải lại hoặc chuyển trang quá lâu. Tab được giữ mở; chờ trang ổn định rồi thử lại.');
      await new Promise(resolve=>setTimeout(resolve,150));
    }
  }
}
export async function hasVisibleChallenge(page) {
  const {html,text,challenge}=await readBrowserDocument(page);
  return challenge||/wafchallenge|SlardarWAF/i.test(html)||/verify you are human|verify to continue|security verification|complete the captcha|drag the (?:slider|puzzle)|xác minh bảo mật|kéo thanh trượt/i.test(text.slice(0,15000));
}
const dismissingLogins=new WeakMap();
export function dismissOptionalLogin(page){
  if(dismissingLogins.has(page))return dismissingLogins.get(page);
  // Optional prompts must never turn a navigation race into a failed data read.
  const task=closeOptionalLogin(page).catch(()=>false).finally(()=>dismissingLogins.delete(page));dismissingLogins.set(page,task);return task;
}
async function closeOptionalLogin(page) {
  if(page.isClosed()||!/^https:\/\/(?:www\.)?tiktok\.com\//.test(page.url()))return false;
  const title=/^(?:Log in to TikTok|Log into TikTok|Đăng nhập (?:vào )?TikTok)$/i;
  if(!await page.getByText(title,{exact:true}).count()||await hasVisibleChallenge(page))return false;
  const dialogs=page.locator('[role="dialog"], [data-e2e="login-modal"], #login-modal, [class*="DivModalContainer"], [class*="ModalContainer"]').filter({has:page.getByText(title,{exact:true})});
  const candidates=await dialogs.all();
  for(const heading of await page.getByText(title,{exact:true}).all()){
    const ancestor=heading.locator('xpath=ancestor::*[.//*[@data-e2e="modal-close-inner-button"] or .//*[@data-e2e="modal-close-button"] or .//button[@aria-label="Close"] or .//button[@aria-label="Đóng"]][1]');
    if(await ancestor.count())candidates.push(ancestor);
  }
  for(const dialog of candidates){
    if(!await dialog.isVisible())continue;
    const buttons=dialog.locator('[data-e2e="modal-close-inner-button"], [data-e2e="modal-close-button"], [data-e2e="login-close-button"], button[aria-label="Close" i], button[aria-label="Đóng" i], [role="button"][aria-label="Close" i], [class*="DivCloseWrapper"], [class*="DivCloseButton"]');
    for(const button of await buttons.all())if(await button.isVisible()){
      try{await button.click({timeout:1500});return true;}
      catch(error){if(!navigating(error)&&!page.isClosed())continue;return false;}
    }
  }
  return false;
}

export function createBrowserScanner({ dataDir, browserPath = findBrowser(), headless = process.env.TIKTOK_HEADLESS === '1' ||
  (process.platform === 'linux' && !process.env.DISPLAY), pacer = tiktokPacer, settleMs = 1500,
  verificationTimeoutMs = 300_000, profileTimeoutMs = 20_000, settingsPath, credentialsPath, captchaCredentials, sadCaptchaSolver, localCaptchaSolver,
  launchContext = (directory,options)=>chromium.launchPersistentContext(directory,options) } = {}) {
  let context, opening, sharedPage, closed = false;
  const credentials=captchaCredentials||createCaptchaCredentials(credentialsPath||join(dataDir,'captcha-secret.json'));
  const solver=sadCaptchaSolver||createSadCaptchaSolver({getKey:credentials.get});
  const localSolver=localCaptchaSolver||createLocalCaptchaSolver();
  const selectedSolver=()=>captchaMode==='local'?localSolver:solver;
  let captchaAttempt=null;
  function solveCaptcha(page,options){
    if(captchaAttempt?.page===page)return captchaAttempt.task;
    const task=selectedSolver().solve(page,options).finally(()=>{if(captchaAttempt?.task===task)captchaAttempt=null;});
    captchaAttempt={page,task};return task;
  }
  const loginMonitors=new Set();
  const monitorLogin=page=>{
    const timer=setInterval(()=>void dismissOptionalLogin(page).catch(()=>{}),1000);timer.unref?.();loginMonitors.add(timer);
    page.once('close',()=>{clearInterval(timer);loginMonitors.delete(timer);});
  };
  let captchaMode='manual',verification=null;
  try{const saved=settingsPath&&JSON.parse(readFileSync(settingsPath,'utf8')).captchaMode;if(['manual','extension','sadcaptcha','local'].includes(saved))captchaMode=saved;}catch{}
  const captchaStatus=()=>({mode:captchaMode,extensionSupport:true,...selectedSolver().status(),...credentials.status(),verification,
    message:captchaMode==='local'?'Giải cục bộ miễn phí · xoay/kéo · không cần API key. Thử nghiệm; chưa xác nhận tỷ lệ thành công trên TikTok thật.':captchaMode==='sadcaptcha'?(credentials.status().keyConfigured?'SadCaptcha API đã có khóa; hỗ trợ thử CAPTCHA xoay/kéo. Chưa bảo đảm được TikTok chấp nhận.':'SadCaptcha API chưa có khóa. Nhập khóa trên máy chạy công cụ để thử.'):captchaMode==='extension'?'Chờ tiện ích hỗ trợ CAPTCHA TikTok đã cài. Chưa xác nhận dịch vụ hoặc API key.':credentials.status().keyConfigured?'Chế độ thủ công. Đã có khóa SadCaptcha để thử khi cần.':'Chưa cấu hình dịch vụ tự giải. CAPTCHA cần xác minh trong trình duyệt.'});
  async function open() {
    if (closed) throw new ProfileError('BROWSER_CLOSED','Phiên quét đã dừng.');
    if (!browserPath) throw new ProfileError('BROWSER_NOT_FOUND','Cần cài Chrome hoặc Edge trên máy chạy công cụ để tự quét video.');
    if (context) return context;
    if (opening) return opening;
    opening = (async () => {
      mkdirSync(dataDir,{recursive:true});
      const options = { executablePath: browserPath, headless, ignoreHTTPSErrors: false,
        chromiumSandbox: browserSandboxEnabled(),ignoreDefaultArgs:['--disable-extensions'] };
      const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
      if (proxy) {
        const url = new URL(proxy);
        options.proxy = { server:`${url.protocol}//${url.hostname}${url.port?':'+url.port:''}`,
          ...(url.username ? {username:decodeURIComponent(url.username),password:decodeURIComponent(url.password)} : {}) };
      }
      try {
        context = await launchContext(dataDir,options);
        context.pages().forEach(monitorLogin);context.on('page',monitorLogin);
        context.on('close',()=>{for(const timer of loginMonitors)clearInterval(timer);loginMonitors.clear();context=null;sharedPage=null;});
        return context;
      } catch { throw new ProfileError('BROWSER_START_FAILED','Không mở được Chrome/Edge. Đóng phiên quét cũ, kiểm tra trình duyệt đã cài và thử lại.'); }
    })();
    try { return await opening; } finally { opening=null; }
  }

  async function read(username,{id=null,profileOnly=false,channelSnapshot=false,singlePage=false,limit=50,delayMs=DEFAULT_DELAY_SECONDS*1000,signal,onProgress=()=>{},onVideo=()=>{}}={}) {
    username=parseUsername(username);
    const videos=new Map(), links=new Map(), ranks=new Map(), pending=new Set(), inFlight=new Set();
    let page, rateError=null, hasMore=true, profile=null, profileRank=-1;
    const acceptProfile=(value,rank)=>{if(value&&rank>=profileRank&&(!hasProfileCounters(profile)||hasProfileCounters(value))){profile=value;profileRank=rank;}};
    const emit=updates=>onProgress({found:links.size,withMetrics:[...videos.values()].filter(v=>v.views!=null).length,...updates});
    const cancelled=()=>{if(signal?.aborted||closed)throw new ProfileError('SCAN_CANCELLED','Đã dừng quét theo yêu cầu.');};
    const wait=async()=>{
      cancelled();if(rateError)throw rateError;
      await pacer.wait({delayMs,signal,onWait:nextAt=>emit({phase:'waiting',nextAt,message:'Đang nghỉ trước lượt tải tiếp theo.'})});
      cancelled();if(rateError)throw rateError;
    };
    const add=(video,rank,metricSource)=>{
      if(id&&video.id!==id)return;
      if(!links.has(video.id)&&links.size>=limit)return;
      if((ranks.get(video.id)??-1)>rank)return;
      const value={...video,source:'browser',metricSource};
      const old=videos.get(video.id);
      if(old?.views!=null&&value.views==null)return;
      const {observedAt,...previous}=old||{};
      if(JSON.stringify(previous)===JSON.stringify(value))return;
      value.observedAt=new Date().toISOString();
      videos.set(video.id,value);ranks.set(video.id,rank);links.set(video.id,video.url);
      // A detail refresh returns only the final settled result, never provisional HTML counters.
      if(!id)onVideo(value);
    };
    const relevant=url=>{
      try {const parsed=new URL(url);return parsed.hostname==='www.tiktok.com'&&
        (channelSnapshot?/^\/api\/(?:user\/detail|post\/item_list|item\/detail)\//.test(parsed.pathname):profileOnly?/^\/api\/user\/detail\//.test(parsed.pathname):id?/^\/api\/(?:item|video)\/detail\//.test(parsed.pathname):/^\/api\/(?:post\/item_list|item\/detail)\//.test(parsed.pathname));}
      catch{return false;}
    };
    const onRequest=request=>{if(relevant(request.url()))inFlight.add(request);};
    const onFinished=request=>inFlight.delete(request);
    const onResponse=response=>{
      if(!relevant(response.url()))return;
      if(response.status()===429){pacer.cooldown(retryAfterMs(response.headers()['retry-after']));rateError=new ProfileError('RATE_LIMITED','TikTok báo giới hạn 429. Đã dừng quét; chờ rồi thử lại.');return;}
      if(!response.headers()['content-type']?.includes('json')||Number(response.headers()['content-length']||0)>4_000_000)return;
      const task=response.json().then(data=>{
        if(profileOnly||channelSnapshot)acceptProfile(extractProfileData(data,username),1);
        if(profileOnly)return;
        for(const video of extractChannelVideoData(data,username))add(video,id?3:1,id?'video-detail':'channel-list');
        if(!id&&typeof data.hasMore==='boolean')hasMore=data.hasMore;
      }).catch(()=>{}).finally(()=>pending.delete(task));pending.add(task);
    };
    const settle=async()=>{
      await new Promise(resolve=>setTimeout(resolve,settleMs));
      const deadline=Date.now()+8000;
      while(inFlight.size&&Date.now()<deadline){cancelled();if(rateError)throw rateError;await new Promise(resolve=>setTimeout(resolve,200));}
      await Promise.allSettled([...pending]);
      cancelled();if(rateError)throw rateError;
      await dismissOptionalLogin(page);
    };
    const verify=async()=>{
      if(!await hasVisibleChallenge(page))return false;
      pacer.cooldown(Math.max(delayMs,60_000));
      if(['sadcaptcha','local'].includes(captchaMode)){
        verification={username,id,url:page.url(),startedAt:new Date().toISOString()};
        emit({phase:'verification',nextAt:null,message:captchaMode==='local'?'Đang thử giải CAPTCHA trên máy, không dùng dịch vụ trả phí.':'Đang thử SadCaptcha API cho CAPTCHA xoay/kéo.'});
        await solveCaptcha(page,{signal,onProgress:message=>emit({phase:'verification',nextAt:null,message})});
        await settle();
        if(await hasVisibleChallenge(page))throw new ProfileError('CAPTCHA_NOT_ACCEPTED','TikTok vẫn hiển thị CAPTCHA sau lượt thử. Dữ liệu cũ được giữ.');
        verification=null;return true;
      }
      if(headless)throw new ProfileError('BROWSER_VERIFICATION_REQUIRED','TikTok yêu cầu CAPTCHA. Quét đã dừng, giữ số liệu cũ. Chạy trên máy cá nhân để xác minh trong Chrome/Edge.');
      await page.bringToFront();
      verification={username,id,url:page.url(),startedAt:new Date().toISOString()};
      emit({phase:'verification',nextAt:null,message:captchaMode==='extension'?'Đang chờ tiện ích giải CAPTCHA đã cài trong trình duyệt. Nếu chưa có dịch vụ, bạn cần xác minh thủ công; tối đa 5 phút.':'Đang tạm dừng vì CAPTCHA. Hoàn tất xác minh trong tab TikTok đang mở; công cụ chờ tối đa 5 phút và không tải trang khác.'});
      const deadline=Date.now()+verificationTimeoutMs;
      while(await hasVisibleChallenge(page)){
        cancelled();if(Date.now()>=deadline)throw new ProfileError('BROWSER_VERIFICATION_REQUIRED','Chưa hoàn tất CAPTCHA. Tab được giữ mở để bạn xác minh; quét lại sau khi hoàn tất.');
        await new Promise(resolve=>setTimeout(resolve,500));
      }
      await settle();
      verification=null;
      return true;
    };
    const abort=()=>void page?.close().catch(()=>{});
    try {
      // Do not open a blank browser while the action waits in the queue.
      await wait();emit({phase:'opening',nextAt:null,message:'Đang mở trang TikTok bằng trình duyệt.'});
      const ctx=await open();cancelled();
      if(!sharedPage||sharedPage.isClosed())sharedPage=ctx.pages().find(p=>p.url()==='about:blank')||await ctx.newPage();
      page=sharedPage;
      for(const blank of ctx.pages())if(blank!==page&&blank.url()==='about:blank')await blank.close();
      signal?.addEventListener('abort',abort,{once:true});
      page.on('request',onRequest);page.on('requestfinished',onFinished);page.on('requestfailed',onFinished);page.on('response',onResponse);
      // Never navigate away from an unfinished verification screen from the previous action.
      if(page.url()!=='about:blank'&&await verify())await wait();
      try {
        const response=await page.goto(id?`https://www.tiktok.com/@${username}/video/${id}`:`https://www.tiktok.com/@${username}`,{waitUntil:'domcontentloaded',timeout:45_000});
        if(response?.status()===429){pacer.cooldown(retryAfterMs(response.headers()['retry-after']));throw new ProfileError('RATE_LIMITED','TikTok báo giới hạn 429. Đã dừng quét.');}
      } catch(error) {
        if(error instanceof ProfileError)throw error;
        cancelled();
        if(/ERR_CERT_AUTHORITY_INVALID|ERR_CERT_/i.test(error.message))throw new ProfileError('BROWSER_TLS_ERROR','Trình duyệt chưa tin cậy chứng chỉ proxy cloud. Hãy chạy trên máy cá nhân hoặc cấu hình CA được phê duyệt.');
        if(page.isClosed())throw new ProfileError('BROWSER_CLOSED','Cửa sổ quét đã bị đóng. Bấm cập nhật lại để mở phiên mới.');
        throw new ProfileError('BROWSER_NETWORK_ERROR','Không tải được TikTok. Kiểm tra mạng hoặc proxy trên máy chạy công cụ.');
      }
      let unchanged=0;
      for(let step=0;step<(id||profileOnly||channelSnapshot||singlePage?1:Math.min(30,Math.ceil(limit/8)+6));step++) {
        await settle();await verify();cancelled();
        let document=await readBrowserDocument(page);const html=document.html;
        if(profileOnly||channelSnapshot){
          const deadline=Date.now()+profileTimeoutMs;
          while(true){
            try{acceptProfile(extractProfile((await readBrowserDocument(page)).html,username),0);}catch{}
            if(hasProfileCounters(profile)&&!inFlight.size)break;
            if(Date.now()>=deadline)break;
            emit({phase:'reading',nextAt:null,message:'Đang chờ TikTok tải tên và chỉ số hồ sơ. Nếu xuất hiện CAPTCHA, hoàn tất trong tab đang mở.'});
            await new Promise(resolve=>setTimeout(resolve,250));await settle();await verify();
          }
          if(!hasProfileCounters(profile)||inFlight.size)throw new ProfileError('PROFILE_STATS_UNAVAILABLE','Trang TikTok chưa cung cấp chỉ số hồ sơ. Có thể cần hoàn tất xác minh rồi bấm cập nhật lại.');
          emit({phase:'collecting',nextAt:null,message:'Đã đọc tên và chỉ số hồ sơ từ trang TikTok.'});
          if(profileOnly)return {profile:{...profile,source:'browser'}};
          document=await readBrowserDocument(page);
        }
        if(id){try{add(extractVideo(html,username,id),2,'video-detail');}catch(error){if(!videos.has(id)&&error.code==='TIKTOK_CHALLENGE')throw error;}}
        else {
          const embedded=extractChannelVideos(document.html,username);
          embedded.videos.forEach(video=>add(video,0,'channel-list'));
          for(const link of [...embedded.links,...document.links]) {
            try{const parsed=parseVideoLink(link,username);if(links.has(parsed.id)||links.size<limit)links.set(parsed.id,parsed.url);}catch{}
          }
        }
        emit({phase:'collecting',nextAt:null,message:`Đã tìm ${links.size} video, ${[...videos.values()].filter(v=>v.views!=null).length} có lượt xem.`});
        if(id||singlePage||channelSnapshot||links.size>=limit||(!hasMore&&videos.size))break;
        const size=links.size;
        // Pause after completion of a load, not just from navigation start.
        pacer.cooldown(delayMs);await wait();await verify();
        try{await page.evaluate(()=>window.scrollBy(0,innerHeight*1.5));}catch(error){if(!navigating(error))throw error;await readBrowserDocument(page);}
        await settle();
        if(links.size===size)unchanged++;else unchanged=0;
        if(unchanged>=4)break;
      }
      await Promise.allSettled([...pending]);await verify();
      if(rateError)throw rateError;
      if(id&&(inFlight.size||!videos.get(id)||videos.get(id).views==null))throw new ProfileError('METRICS_UNAVAILABLE','Trang video chưa cung cấp lượt xem mới. Giữ số liệu lần trước, không coi là cập nhật thành công.');
      if(!links.size&&!channelSnapshot)throw new ProfileError('VIDEO_LIST_UNAVAILABLE','Trang TikTok chưa cung cấp danh sách video. Có thể cần xác minh hoặc tài khoản bị giới hạn.');
      return {profile:profile?{...profile,source:'browser'}:undefined,videos:[...videos.values()],links:[...links.values()],source:'browser',limited:links.size>=limit||hasMore};
    } catch(error) {
      cancelled();if(error instanceof ProfileError)throw error;
      if(page?.isClosed())throw new ProfileError('BROWSER_CLOSED','Cửa sổ quét đã bị đóng. Bấm cập nhật lại để mở phiên mới.');
      if(navigating(error))throw new ProfileError('BROWSER_NAVIGATION_ERROR','TikTok đang chuyển hoặc tải lại trang. Dữ liệu đã lấy được được giữ; chờ trang ổn định rồi thử lại.');
      throw new ProfileError('BROWSER_READ_ERROR','Không đọc được nội dung trang TikTok. Tab được giữ mở; kiểm tra CAPTCHA hoặc thông báo trong Chrome/Edge rồi thử lại.');
    } finally {
      verification=null;
      signal?.removeEventListener('abort',abort);
      if(page){page.off('request',onRequest);page.off('requestfinished',onFinished);page.off('requestfailed',onFinished);page.off('response',onResponse);}
      // Keep the loaded tab and verification visible. Later actions reuse it.
      pacer.cooldown(delayMs);
    }
  }
  let tasks=Promise.resolve();
  function scheduledRead(username,options){const task=tasks.then(()=>read(username,options));tasks=task.catch(()=>{});return task;}
  return { available:!!browserPath, read:scheduledRead,
    captchaStatus,
    setCaptchaMode(mode){
      if(captchaAttempt)throw new ProfileError('BAD_REQUEST','Đang giải CAPTCHA. Chờ lượt hiện tại kết thúc trước khi đổi chế độ.');
      if(!['manual','extension','sadcaptcha','local'].includes(mode))throw new ProfileError('BAD_REQUEST','Chọn giải cục bộ miễn phí, thủ công, tiện ích hoặc SadCaptcha API.');
      if(settingsPath){mkdirSync(dirname(settingsPath),{recursive:true});writeFileSync(settingsPath+'.tmp',JSON.stringify({captchaMode:mode}));renameSync(settingsPath+'.tmp',settingsPath);}
      captchaMode=mode;return captchaStatus();
    },
    saveCaptchaKey(apiKey){credentials.save(apiKey);return captchaStatus();},
    clearCaptchaKey(){credentials.clear();return captchaStatus();},
    async testCaptcha(){
      if(!sharedPage||sharedPage.isClosed())throw new ProfileError('BROWSER_CLOSED','Chưa có tab TikTok. Bắt đầu cập nhật một kênh để mở tab trước.');
      if(!await hasVisibleChallenge(sharedPage))return {state:'no_captcha',requestSent:false};
      if(!['local','sadcaptcha'].includes(captchaMode))throw new ProfileError('CAPTCHA_MODE_REQUIRED','Chọn Giải cục bộ miễn phí hoặc SadCaptcha API trước khi bấm thử.');
      return solveCaptcha(sharedPage);
    },
    async focus(){if(!sharedPage||sharedPage.isClosed())throw new ProfileError('BROWSER_CLOSED','Chưa có tab TikTok đang mở. Bắt đầu cập nhật một kênh trước.');await sharedPage.bringToFront();return captchaStatus();},
    async openCaptchaSettings(){
      if(headless)throw new ProfileError('BROWSER_DISPLAY_REQUIRED','Cài tiện ích trên máy cá nhân có cửa sổ Chrome/Edge.');
      const ctx=await open();const page=ctx.pages().find(value=>value.url()==='about:blank')||await ctx.newPage();await page.goto('chrome://extensions/');await page.bringToFront();return captchaStatus();
    },
    async profile(username,options){const result=await scheduledRead(username,{...options,profileOnly:true});return result.profile;},
    channel:(username,options)=>scheduledRead(username,{...options,channelSnapshot:true,singlePage:true}),
    discover:(username,options)=>scheduledRead(username,options),
    async video(link,username,options){const parsed=parseVideoLink(link,username);const result=await scheduledRead(username,{...options,id:parsed.id,limit:1});return result.videos.find(video=>video.id===parsed.id);},
    close:async()=>{closed=true;await context?.close();context=null;sharedPage=null;},
  };
}
