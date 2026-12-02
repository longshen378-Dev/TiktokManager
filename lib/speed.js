import { ProfileError } from './tiktok.js';
export const FAST_DELAY_SECONDS=5;
export const FAST_VIDEO_LIMIT=20;
export const PROFILE_CACHE_MS=5*60*1000;
export function speedOptions(fastMode=true){
  if(typeof fastMode!=='boolean')throw new ProfileError('BAD_REQUEST','Chế độ nhanh cần là true hoặc false.');
  return fastMode?{delaySeconds:FAST_DELAY_SECONDS,limit:FAST_VIDEO_LIMIT,verifyDetails:false,listOnly:true,singlePage:true}:
    {delaySeconds:15,limit:50,verifyDetails:true,listOnly:false,singlePage:false};
}
