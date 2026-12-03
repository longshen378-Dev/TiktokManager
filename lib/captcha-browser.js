import { ProfileError } from './tiktok.js';
const fail=(code,message)=>new ProfileError(code,message);
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export const check=signal=>{if(signal?.aborted)throw fail('SCAN_CANCELLED','Đã dừng giải CAPTCHA.');};

async function visible(scope,selector){for(const item of await scope.locator(selector).all())if(await item.isVisible())return item;return null;}
export async function findCaptchaChallenge(page){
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

export async function imageData(locator){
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

export async function dragAnswer(page,challenge,answer,{signal}={}){
  const thumb=await challenge.thumb.boundingBox(),track=await challenge.track.boundingBox();
  if(!thumb||!track||thumb.width<=0||track.width<=thumb.width||track.width>2000)throw fail('CAPTCHA_LAYOUT_CHANGED','Không đọc được kích thước thanh trượt. Không kéo khi tọa độ chưa hợp lệ.');
  const startX=thumb.x+thumb.width/2,y=thumb.y+thumb.height/2,travel=track.width-thumb.width;
  let targetX,targetPieceX;
  if(challenge.type==='rotate')targetX=track.x+thumb.width/2+travel*(answer.slideFraction??answer.angle/360);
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


export async function waitForCaptchaClear(page,{signal,timeoutMs=7000}={}){
 const deadline=Date.now()+timeoutMs;let absent=0;
 while(Date.now()<deadline){
  check(signal);if(page.isClosed())throw fail('BROWSER_CLOSED','Tab TikTok đã bị đóng trong khi xác minh.');
  let present=false;
  for(const frame of page.frames())if(await visible(frame,'.captcha-verify-container, .captcha-disable-scroll, .captcha_verify_container, #captcha_container')){present=true;break;}
  absent=present?0:absent+1;if(absent>=3)return;await pause(200);
 }
 throw fail('CAPTCHA_NOT_ACCEPTED','Đã kéo thanh trượt nhưng TikTok chưa bỏ CAPTCHA. Giữ tab để kiểm tra; không tự thử liên tục.');
}
