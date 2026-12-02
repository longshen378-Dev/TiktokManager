import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';
import { createStore } from './lib/store.js';
import { parseUsername, fetchProfile, ProfileError, hasProfileCounters } from './lib/tiktok.js';
import { parseVideoLink, fetchVideo, discoverChannelVideos, engagementRate, summarizeVideos } from './lib/videos.js';
import { createBrowserScanner } from './lib/browser-scanner.js';
import { createScanManager } from './lib/scans.js';
import { DEFAULT_DELAY_SECONDS } from './lib/pacer.js';
import { speedOptions, PROFILE_CACHE_MS } from './lib/speed.js';
import { extractChannelVideos } from './lib/videos.js';

const root = dirname(fileURLToPath(import.meta.url));
const fields = ['username', 'displayName', 'profileUrl', 'followers', 'following', 'likes', 'videos', 'verified', 'privateAccount', 'bio', 'group', 'status', 'notes', 'lastSuccessAt', 'syncError'];
export function exportCsv(accounts) {
  const cell = value => {
    let text = value == null ? '' : String(value);
    if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  return '\uFEFF' + [fields.join(','), ...accounts.map(account => fields.map(key => cell(account[key])).join(','))].join('\r\n');
}

export function exportVideosCsv(videos) {
  const keys = ['username', 'id', 'url', 'caption', 'publishedAt', 'duration', 'views', 'likes', 'comments', 'shares', 'saves', 'engagementRate', 'viewGrowth', 'growthSince', 'source', 'lastSuccessAt', 'lastMetadataAt', 'syncError'];
  const cell = value => {
    let text = value == null ? '' : String(value);
    if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  return '\uFEFF' + [keys.join(','), ...videos.map(video => keys.map(key => cell(video[key])).join(','))].join('\r\n');
}

async function jsonBody(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new ProfileError('BAD_REQUEST', 'Yêu cầu cần dữ liệu JSON.');
  let size = 0; const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64_000) throw new ProfileError('BAD_REQUEST', 'Dữ liệu quá lớn (tối đa 64 KB).');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw new ProfileError('BAD_REQUEST', 'JSON không hợp lệ.'); }
}

export function createApp({ store = createStore(process.env.DATA_FILE || join(root, 'data/accounts.sqlite')), profileFetcher = fetchProfile,
  videoFetcher = fetchVideo, videoDiscoverer = discoverChannelVideos, browserScanner } = {}) {
  const browser=browserScanner||createBrowserScanner({dataDir:join(root,'data/browser-profile'),settingsPath:join(root,'data/browser-settings.json'),credentialsPath:join(root,'data/captcha-secret.json')});
  const defaultProviders=videoFetcher===fetchVideo&&videoDiscoverer===discoverChannelVideos;
  const useBrowser=defaultProviders&&process.env.TIKTOK_SCAN_MODE!=='http';
  const discover=(username,options)=>useBrowser?browser.discover(username,options):videoDiscoverer(username,videoDiscoverer===discoverChannelVideos?options?.fetcher:options);
  const refresh=(link,username,options)=>useBrowser?browser.video(link,username,options):videoFetcher(link,username,videoFetcher===fetchVideo?options?.fetcher:options);
  const scans=createScanManager({store,discover,refresh});
  const videoRefreshes=new Map();
  const profileJobs=new Map(),pendingScans=new Set(),readyScans=new Set();
  let profileSequence=0,closing=false;
  const activeProfile=job=>job&&['queued','running'].includes(job.state.status);
  const profileState=username=>profileJobs.get(username)?.state||null;
  const annotatedAccount=account=>account?{...account,videoScan:scans.state(account.username),profileSync:profileState(account.username)}:null;
  let queue = Promise.resolve();
  const running = new Map();
  function queued(key, action) {
    if (running.has(key)) return running.get(key);
    const pending = queue.then(action);
    running.set(key, pending);
    queue = pending.catch(() => {});
    pending.finally(() => running.delete(key)).catch(() => {});
    return pending;
  }
  function sync(username,{fastMode=false,force=true}={}) {
    const speed=speedOptions(fastMode);
    if(activeProfile(profileJobs.get(username)))return profileJobs.get(username).promise;
    const job={controller:new AbortController(),scanOptions:speed,state:{id:++profileSequence,status:'queued',phase:'queued',message:'Đang xếp hàng lấy hồ sơ TikTok.',nextAt:null,fastMode,scanVideosPending:pendingScans.has(username)}};
    profileJobs.set(username,job);
    const state=job.state;
    const cancelled=()=>closing||job.controller.signal.aborted||!store.get(username);
    job.promise=queued(`profile:${username}`, async () => {
      state.status='running';state.phase='fetching';state.message='Đang lấy tên và chỉ số hồ sơ TikTok.';
      let result,snapshot=null;
      try {
        if(cancelled())throw new ProfileError('PROFILE_CANCELLED','Đã dừng cập nhật hồ sơ.');
        const current=store.get(username);
        if(fastMode&&!force&&!current.syncError&&hasProfileCounters(current)&&Date.now()-Date.parse(current.lastSuccessAt)<PROFILE_CACHE_MS){
          result=current;state.status='completed';state.cached=true;state.message='Dùng lại hồ sơ đã cập nhật trong 5 phút; không gửi yêu cầu TikTok mới.';return result;
        }
        const browserAllowed=typeof browser.profile==='function'&&(profileFetcher===fetchProfile||browserScanner)&&process.env.TIKTOK_PROFILE_MODE!=='http';
        const readBrowser=async()=>{
          state.phase='browser';state.message='Trang HTML chưa cung cấp hồ sơ. Đang mở Chrome/Edge; nếu có CAPTCHA, hãy xác minh trong cửa sổ đó.';
          const options={delayMs:speed.delaySeconds*1000,limit:speed.limit,signal:job.controller.signal,onProgress:updates=>{
            if(cancelled())return;const {phase,message,nextAt}=updates;Object.assign(state,{phase,message,nextAt:nextAt??null});
          }};
          if(fastMode&&pendingScans.has(username)&&typeof browser.channel==='function'){const combined=await browser.channel(username,options);snapshot=combined;return combined.profile;}
          return browser.profile(username,options);
        };
        let profile;
        if(browserAllowed&&store.get(username).source==='browser')profile=await readBrowser();
        else {
          try {
            profile=await (profileFetcher===fetchProfile?profileFetcher(username,undefined,{delayMs:speed.delaySeconds*1000,signal:job.controller.signal,onHtml:fastMode&&pendingScans.has(username)?html=>{snapshot={...extractChannelVideos(html,username),source:'profile',limited:true};snapshot.videos=snapshot.videos.map(video=>({...video,metricSource:'channel-list'}));}:undefined,onWait:nextAt=>Object.assign(state,{phase:'waiting',nextAt,message:'Đang nghỉ trước yêu cầu lấy hồ sơ tiếp theo.'})}):profileFetcher(username));
            if(!hasProfileCounters(profile))throw new ProfileError('PROFILE_STATS_UNAVAILABLE','TikTok chưa cung cấp chỉ số hồ sơ.');
          }catch(error){
            if(cancelled())throw error;
            if(!browserAllowed||!['ACCESS_BLOCKED','TIKTOK_CHALLENGE','PROFILE_UNAVAILABLE','PROFILE_STATS_UNAVAILABLE'].includes(error.code))throw error;
            profile=await readBrowser();
          }
        }
        if(cancelled())throw new ProfileError('PROFILE_CANCELLED','Đã dừng cập nhật hồ sơ.');
        if(!hasProfileCounters(profile))throw new ProfileError('PROFILE_STATS_UNAVAILABLE','Trang TikTok chưa cung cấp các chỉ số hồ sơ.');
        result=store.success(username,profile);state.status='completed';state.message='Đã lấy tên và chỉ số hồ sơ.';
        job.scanOptions={...speed,snapshot:fastMode&&snapshot?.links?.length?snapshot:null};
        if(pendingScans.has(username))readyScans.add(username);
      }
      catch (error) {
        const safeError=cancelled()?new ProfileError('PROFILE_CANCELLED','Đã dừng cập nhật hồ sơ.'):error instanceof ProfileError?error:new ProfileError('FETCH_ERROR','Không thể cập nhật hồ sơ. Hãy thử lại sau.');
        state.status=cancelled()?'cancelled':'failed';state.message=safeError.message;state.errorCode=safeError.code;
        if(!closing&&store.get(username))result=store.failure(username,safeError);
      } finally {
        state.phase=state.status;state.nextAt=null;
        // Finish initial profiles before placing long video scans into the browser queue.
        if(!closing&&![...profileJobs.values()].some(activeProfile))for(const name of readyScans){
          if(store.get(name)){scans.start(name,profileJobs.get(name)?.scanOptions);pendingScans.delete(name);const entry=profileState(name);if(entry)entry.scanVideosPending=false;}
          readyScans.delete(name);
        }
      }
      return result;
    });
    return job.promise;
  }
  function annotatedVideo(video) {
    const history = store.videoHistory(video.username, video.id);
    const latest=history[0];
    const previous = history.slice(1).find(item=>item.source===latest?.source&&(item.metricSource||null)===(latest?.metricSource||null));
    return { ...video, engagementRate: engagementRate(video),
      viewGrowth: previous?.views != null && history[0]?.views != null ? history[0].views - previous.views : null,
      growthSince: previous?.capturedAt || null };
  }
  function videoPayload(username, days = 0) {
    const videos = store.listVideos(username).map(annotatedVideo);
    return { videos, summary: summarizeVideos(videos, days), discovery: store.getVideoSync(username), scan:scans.state(username), videoRefresh:videoRefreshes.get(username)||null, browserAvailable:browser.available };
  }
  function syncVideo(username, id, delaySeconds=DEFAULT_DELAY_SECONDS) {
    return queued(`video:${username}:${id}`, async () => {
      const video = store.getVideo(username,id);
      if (!video) return null;
      const state={status:'running',phase:'queued',id,delaySeconds,startedAt:new Date().toISOString(),message:'Đang xếp hàng đọc lại trang video.',nextAt:null};videoRefreshes.set(username,state);
      try {
        const data=await refresh(video.url,username,{delayMs:delaySeconds*1000,onProgress:updates=>Object.assign(state,updates)});
        const updated=store.videoSuccess(username,id,data);
        state.status=updated?.syncError?'failed':'completed';state.message=updated?.syncError||'Đã cập nhật số liệu video.';state.errorCode=updated?.syncCode;
        return updated;
      }
      catch (error) {
        const safe=error instanceof ProfileError?error:new ProfileError('FETCH_ERROR','Không cập nhật được video. Hãy thử lại sau.');
        Object.assign(state,{status:'failed',message:safe.message,errorCode:safe.code});return store.videoFailure(username,id,safe);
      } finally {state.nextAt=null;state.phase=state.status;}
    });
  }
  const server = createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const send = (status, data) => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(data));
    };
    try {
      const url = new URL(request.url, 'http://localhost');
      const path = url.pathname;
      if (!['GET', 'HEAD'].includes(request.method)) {
        const origin = request.headers.origin;
        if (request.headers['sec-fetch-site'] === 'cross-site' || (origin && origin !== `http://${request.headers.host}` && origin !== `https://${request.headers.host}`)) {
          return send(403, { error: 'Không chấp nhận yêu cầu từ website khác.' });
        }
      }
      if (request.method === 'GET' && path === '/api/health') return send(200, { ok: true, accounts: store.list().length });
      if (request.method === 'GET' && path === '/api/accounts') return send(200, { accounts: store.list().map(annotatedAccount),captcha:browser.captchaStatus?.()||null });
      if(request.method==='POST'&&path.startsWith('/api/browser/captcha/')){
        const body=await jsonBody(request);const action=path.slice('/api/browser/captcha/'.length);
        if(action==='test'){const result=await browser.testCaptcha?.();return send(200,{result,captcha:browser.captchaStatus?.()});}
        const handler=action==='mode'?()=>browser.setCaptchaMode?.(body.mode):action==='key'?()=>browser.saveCaptchaKey?.(body.apiKey):action==='clear-key'?()=>browser.clearCaptchaKey?.():action==='focus'?()=>browser.focus?.():action==='settings'?()=>browser.openCaptchaSettings?.():null;
        if(!handler)return send(404,{error:'Thao tác trình duyệt không tồn tại.'});
        return send(200,{captcha:await handler()});
      }
      if (request.method === 'GET' && path === '/api/export.csv') {
        response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="tiktok-accounts.csv"', 'Cache-Control': 'no-store' });
        return response.end(exportCsv(store.list()));
      }
      if (request.method === 'POST' && path === '/api/accounts') {
        const body = await jsonBody(request);
        if (!Array.isArray(body.links) || body.links.length < 1 || body.links.length > 50) throw new ProfileError('BAD_REQUEST', 'Nhập từ 1 đến 50 link mỗi lần.');
        const usernames = [...new Set(body.links.map(parseUsername))];
        if('scanVideos' in body&&typeof body.scanVideos!=='boolean')throw new ProfileError('BAD_REQUEST','Tùy chọn quét video cần là true hoặc false.');
        if('refreshProfiles' in body&&typeof body.refreshProfiles!=='boolean')throw new ProfileError('BAD_REQUEST','Tùy chọn lấy hồ sơ cần là true hoặc false.');
        const speed=speedOptions(body.fastMode??true);
        const newUsernames=usernames.filter(username=>!store.get(username));
        usernames.forEach(username=>store.add(username));
        if(body.scanVideos===true)for(const username of newUsernames)pendingScans.add(username);
        const refreshesStarted=body.refreshProfiles===true||body.scanVideos===true?usernames.map(username=>{void sync(username,{fastMode:!speed.verifyDetails,force:false}).catch(()=>{});return username;}):[];
        const results=usernames.map(username=>({account:annotatedAccount(store.get(username))}));
        return send(201, { results,refreshesStarted,scansStarted:[],scansQueued:body.scanVideos===true?newUsernames:[] });
      }
      const videoMatch = path.match(/^\/api\/accounts\/([^/]+)\/videos(?:\/(scan|discover|export\.csv|\d{10,22})(?:\/(refresh|history|metrics|cancel))?)?$/);
      if (videoMatch) {
        const username = parseUsername(decodeURIComponent(videoMatch[1]));
        if (!store.get(username)) return send(404, { error: 'Không tìm thấy tài khoản.' });
        const action = videoMatch[2]; const subaction = videoMatch[3];
        const days = Number(url.searchParams.get('days') || 0);
        if (![0,7,30,90].includes(days)) throw new ProfileError('BAD_REQUEST','Khoảng ngày không hợp lệ.');
        if (request.method === 'GET' && !action) return send(200,videoPayload(username,days));
        if(action==='scan') {
          if(request.method==='GET'&&!subaction)return send(200,{scan:scans.state(username)});
          if(request.method==='POST'&&!subaction){const body=await jsonBody(request);return send(202,{scan:scans.start(username,{delaySeconds:body.delaySeconds??DEFAULT_DELAY_SECONDS,limit:body.limit??50,verifyDetails:body.verifyDetails??true,listOnly:body.listOnly??false,singlePage:body.singlePage??false})});}
          if(request.method==='POST'&&subaction==='cancel'){await jsonBody(request);return send(200,{scan:scans.cancel(username)});}
        }
        if (request.method === 'GET' && action === 'export.csv' && !subaction) {
          const videos = store.listVideos(username).map(annotatedVideo).filter(video => !days || (video.publishedAt && Date.parse(video.publishedAt) >= Date.now() - days * 86_400_000 && Date.parse(video.publishedAt) <= Date.now()));
          response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${username}-videos.csv"`, 'Cache-Control':'no-store' });
          return response.end(exportVideosCsv(videos));
        }
        if (request.method === 'POST' && !action) {
          const body = await jsonBody(request);
          if (!Array.isArray(body.links) || !body.links.length || body.links.length > 50) throw new ProfileError('BAD_REQUEST','Nhập từ 1 đến 50 link video mỗi lần.');
          const parsed = body.links.map(link => parseVideoLink(link,username));
          const ids = [...new Set(parsed.map(video => video.id))];
          ids.forEach(id => store.addVideo(username,id));
          return send(201,{ ...videoPayload(username,days), addedIds: ids });
        }
        if (request.method === 'POST' && action === 'discover' && !subaction) {
          await jsonBody(request);
          const result = await queued(`discover:${username}`, async () => {
            try {
              const found = await videoDiscoverer(username);
              if (!store.get(username)) return null;
              const parsed = found.links.map(link => parseVideoLink(link,username));
              const unique = [...new Map(parsed.map(video => [video.id,video])).values()];
              if (!unique.length) throw new ProfileError('VIDEO_LIST_UNAVAILABLE','Không lấy được danh sách video. Bạn có thể dán link video để theo dõi.');
              const selected = unique.slice(0,50);
              for (const video of selected) {
                store.addVideo(username,video.id);
                const data = found.videos.find(item => item.id === video.id);
                if (data) store.videoSuccess(username,video.id,data);
              }
              const now = new Date().toISOString();
              store.setVideoSync(username,{lastAttemptAt:now,lastSuccessAt:now,syncError:null,syncCode:null,source:found.source,discovered:unique.length,imported:selected.length});
              return { importedIds: selected.map(video => video.id), needsRefresh: selected.filter(video => !found.videos.some(item => item.id === video.id)).map(video => video.id), limited: true };
            } catch (error) {
              if (!store.get(username)) return null;
              const safe = error instanceof ProfileError ? error : new ProfileError('FETCH_ERROR','Không lấy được danh sách video.');
              store.setVideoSync(username,{lastAttemptAt:new Date().toISOString(),syncError:safe.message,syncCode:safe.code});
              return { importedIds: [], needsRefresh: [], limited: true };
            }
          });
          return result ? send(200,{ ...videoPayload(username,days), ...result }) : send(404,{error:'Tài khoản đã bị xóa.'});
        }
        if (/^\d+$/.test(action || '')) {
          const id = action;
          if (!store.getVideo(username,id)) return send(404,{error:'Video chưa được theo dõi.'});
          if (request.method === 'GET' && subaction === 'history') return send(200,{history:store.videoHistory(username,id)});
          if (request.method === 'POST' && subaction === 'refresh') {
            const body=await jsonBody(request);const delaySeconds=body.delaySeconds??DEFAULT_DELAY_SECONDS;
            if(!Number.isInteger(delaySeconds)||delaySeconds<3||delaySeconds>60)throw new ProfileError('BAD_REQUEST','Độ trễ cần 3–60 giây.');
            const video = await syncVideo(username,id,delaySeconds);
            return video ? send(200,{video:annotatedVideo(video)}) : send(404,{error:'Video đã bị xóa.'});
          }
          if (request.method === 'POST' && subaction === 'metrics') {
            const body = await jsonBody(request); const values = {};
            for (const key of ['views','likes','comments','shares','saves']) {
              const value = body[key] ?? null;
              if (value !== null && (!Number.isSafeInteger(value) || value < 0)) throw new ProfileError('BAD_REQUEST',`${key} phải là số nguyên không âm hoặc để trống.`);
              values[key] = value;
            }
            if (values.views == null) throw new ProfileError('BAD_REQUEST','Cần nhập lượt xem để lưu mốc theo dõi.');
            const video = store.videoSuccess(username,id,{ ...values, source:'manual' });
            return send(200,{video:annotatedVideo(video)});
          }
          if (request.method === 'DELETE' && !subaction) {
            await jsonBody(request);store.removeVideo(username,id);return send(200,{ok:true});
          }
        }
        return send(404,{error:'Đường dẫn video không tồn tại.'});
      }
      const match = path.match(/^\/api\/accounts\/([^/]+)(?:\/(refresh|history)(?:\/(cancel))?)?$/);
      if (match) {
        const username = parseUsername(decodeURIComponent(match[1]));
        if (!store.get(username)) return send(404, { error: 'Không tìm thấy tài khoản.' });
        if (request.method === 'GET' && match[2] === 'history'&&!match[3]) return send(200, { history: store.history(username) });
        if (request.method === 'POST' && match[2] === 'refresh'&&match[3]==='cancel') {
          await jsonBody(request);const job=profileJobs.get(username);if(activeProfile(job)){job.controller.abort();job.state.message='Đang dừng cập nhật hồ sơ…';}
          pendingScans.delete(username);readyScans.delete(username);if(job)job.state.scanVideosPending=false;return send(200,{account:annotatedAccount(store.get(username))});
        }
        if (request.method === 'POST' && match[2] === 'refresh'&&!match[3]) {
          const body=await jsonBody(request);if('force' in body&&typeof body.force!=='boolean')throw new ProfileError('BAD_REQUEST','Tùy chọn tải mới cần là true hoặc false.');
          const account = await sync(username,{fastMode:body.fastMode??false,force:body.force??true});
          return account ? send(200, { account:annotatedAccount(account) }) : send(404, { error: 'Tài khoản đã bị xóa.' });
        }
        if (request.method === 'PATCH' && !match[2]) {
          const body = await jsonBody(request); const changes = {};
          for (const [key, limit] of [['group', 80], ['notes', 5000]]) {
            if (key in body) {
              if (typeof body[key] !== 'string' || body[key].length > limit) throw new ProfileError('BAD_REQUEST', `${key} vượt giới hạn ${limit} ký tự.`);
              changes[key] = body[key].trim();
            }
          }
          if ('status' in body) {
            if (!['active', 'paused', 'review'].includes(body.status)) throw new ProfileError('BAD_REQUEST', 'Trạng thái không hợp lệ.');
            changes.status = body.status;
          }
          return send(200, { account: annotatedAccount(store.edit(username, changes)) });
        }
        if (request.method === 'DELETE' && !match[2]) {
          await jsonBody(request);profileJobs.get(username)?.controller.abort();pendingScans.delete(username);readyScans.delete(username);store.remove(username);return send(200,{ok:true});
        }
      }
      const staticFiles = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/videos.js': ['videos.js', 'text/javascript'], '/styles.css': ['styles.css', 'text/css'] };
      if (request.method === 'GET' && staticFiles[path]) {
        const [file, type] = staticFiles[path];
        const content = await readFile(join(root, 'public', file));
        response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` }); return response.end(content);
      }
      send(404, { error: 'Đường dẫn không tồn tại.' });
    } catch (error) {
      if (error instanceof ProfileError || error instanceof URIError) return send(400, { error: error.message });
      console.error('Request failed:', error.name);
      send(500, { error: 'Lỗi máy chủ. Vui lòng thử lại.' });
    }
  });
  server.requestTimeout = 30_000;
  server.on('close',()=>{closing=true;for(const job of profileJobs.values())job.controller.abort();scans.close();void browser.close().catch(()=>{});});
  return { server, store, scans, profiles:{state:profileState,done:username=>profileJobs.get(username)?.promise||Promise.resolve()} };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server, store } = createApp();
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  server.listen(port, host, () => console.log(`TikTok Manager listening on ${host}:${port}`));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(() => { store.close(); process.exit(0); }));
}
