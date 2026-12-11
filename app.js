(() => {
'use strict';
const { bindPlyDownload } = window.PlyTransfer;
const $=id=>document.getElementById(id);
let scenes=[],current=null,videoMode='source',cloudEnabled=false,filter='all';
const number=new Intl.NumberFormat('zh-CN');
const formatBytes=bytes=>(bytes/1024/1024).toFixed(1)+' MB';
const collectionNames={dataset:'数据集',iphone:'iphone随拍生成'};
const collectionOf=item=>item.collection==='iphone'?'iphone':'dataset';
const filteredScenes=()=>scenes.filter(item=>filter==='all'||collectionOf(item)===filter);
function updateFilters(){
  for(const button of document.querySelectorAll('[data-filter]'))button.setAttribute('aria-pressed',String(button.dataset.filter===filter));
}
function updateVideoCaption(){
  if(!current)return;
  const source=videoMode==='source';
  const video=$('sceneVideo');
  const declared=source?(current.inputDurationSeconds??current.frames/current.fps):current.reconstructionDurationSeconds;
  const seconds=video.readyState>=1&&Number.isFinite(video.duration)?video.duration:declared;
  const duration=Number.isFinite(seconds)?' / '+Number(seconds.toFixed(2))+' 秒':'';
  $('videoCaption').textContent=source?'原始生成视频 · '+current.frames+' 帧'+duration:'点云累积与环绕'+duration;
}
function showVideo(){
  if(!current)return;
  const source=videoMode==='source';
  const field=source?'inputVideo':'reconstructionVideo';
  const mediaURL=new URL(current[field],location.href);
  
  const url=mediaURL.href;
  const video=$('sceneVideo');video.pause();video.src=url;video.poster=current.poster;video.load();
  $('videoError').hidden=true;
  $('sourceTab').setAttribute('aria-selected',String(source));$('reconTab').setAttribute('aria-selected',String(!source));
  $('videoContent').setAttribute('aria-labelledby',source?'sourceTab':'reconTab');
  $('videoDownload').href=url;$('videoDownload').download=current.slug+(source?'-generated':'-reconstruction')+'.mp4';
  updateVideoCaption();
  video.setAttribute('aria-label',current.name+(source?'生成视频':'重建预览'));
}
function showCloud(){
  $('cloudPlaceholder').hidden=cloudEnabled;$('cloudFrame').hidden=!cloudEnabled;
  if(cloudEnabled){$('cloudFrame').src='./viewer/index.html?scene='+encodeURIComponent(current.id)+'&v=iphone-20261104';$('cloudFrame').title=current.name+' · 三维点云';}
  else $('cloudFrame').removeAttribute('src');
}
function selectScene(id,{scroll=false,history=true}={}){
  const item=scenes.find(x=>x.id===id);if(!item)return;
  if(filter!=='all'&&collectionOf(item)!==filter)filter=collectionOf(item);
  updateFilters();
  const changed=current?.id!==item.id;
  current=item;const visible=filteredScenes(),index=visible.indexOf(item);
  $('sceneNumber').textContent=String(index+1).padStart(2,'0')+' / '+String(visible.length).padStart(2,'0');
  $('previousScene').disabled=visible.length<2;$('nextScene').disabled=visible.length<2;
  $('sceneName').textContent=item.name;$('sceneDescription').textContent=item.description;
  $('sceneTags').replaceChildren();
  for(const [i,label] of [collectionNames[collectionOf(item)],item.category==='outdoor'?'室外':'室内',number.format(item.points)+' 点'].entries()){const t=document.createElement('span');t.className=i===0?'tag green':'tag';t.textContent=label;$('sceneTags').append(t);}
  $('sceneId').textContent=item.id.replace('rollout_','NO. ').replace('scene_','SCENE ');
  bindPlyDownload($('plyDownload'),item.ply,item.slug+'.ply');
  $('cloudPoster').src=item.poster;$('cloudPoster').alt=item.name;
  $('cloudSize').textContent='完整彩色点云 · '+formatBytes(item.decodedPlyBytes??item.bytes?.ply??0)+' · 按需载入';
  $('sceneNote').textContent='视频与点云一一对应 · 可下载场景文件';
  if(changed){showVideo();showCloud();}renderGrid();
  if(history){const url=new URL(location.href);url.searchParams.set('scene',item.id);url.searchParams.set('collection',filter);window.history.replaceState(null,'','#'+url.searchParams.toString());}
  if(scroll)$('explore').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});
}
function renderGrid(){
  $('sceneGrid').replaceChildren();
  const visible=filteredScenes();
  const groups=filter==='all'?[['dataset','数据集场景'],['iphone','iphone随拍场景']]:[[filter,null]];
  for(const [collection,groupTitle] of groups){
    const items=visible.filter(item=>collectionOf(item)===collection);
    if(!items.length)continue;
    if(groupTitle){
      const heading=document.createElement('h3');heading.className='scene-group-heading';heading.textContent=groupTitle;
      $('sceneGrid').append(heading);
    }
    for(const item of items){
    const button=document.createElement('button');button.className='scene-card';button.dataset.scene=item.id;button.setAttribute('aria-pressed',String(current?.id===item.id));button.setAttribute('aria-label','查看 '+item.name);
    const imageWrap=document.createElement('div');imageWrap.className='card-image';
    const image=document.createElement('img');image.src=item.poster;image.alt=item.name;image.loading='lazy';image.width=640;image.height=384;
    const index=document.createElement('span');index.className='card-index';index.textContent=String(scenes.indexOf(item)+1).padStart(2,'0');
    imageWrap.append(image,index);
    const title=document.createElement(groupTitle?'h4':'h3');title.textContent=item.name;
    const meta=document.createElement('div');meta.className='card-meta';const detail=document.createElement('span');detail.textContent=collectionNames[collectionOf(item)]+' / '+(item.points/10000).toFixed(1)+' 万点';const arrow=document.createElement('span');arrow.textContent='↗';meta.append(detail,arrow);
    button.append(imageWrap,title,meta);button.onclick=()=>selectScene(item.id,{scroll:true});$('sceneGrid').append(button);
    }
  }
}
$('sourceTab').onclick=()=>{if(videoMode!=='source'){videoMode='source';showVideo();}};
$('reconTab').onclick=()=>{if(videoMode!=='reconstruction'){videoMode='reconstruction';showVideo();}};
for(const id of ['sourceTab','reconTab'])$(id).onkeydown=e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){const next=id==='sourceTab'?'reconTab':'sourceTab';$(next).focus();$(next).click();e.preventDefault();}};
$('sceneVideo').onerror=()=>{$('videoError').hidden=false;};
$('sceneVideo').onloadedmetadata=updateVideoCaption;
$('loadCloud').onclick=()=>{if(current){cloudEnabled=true;showCloud();}};
function stepScene(offset){
  const visible=filteredScenes();
  if(current&&visible.length)selectScene(visible[(visible.indexOf(current)+offset+visible.length)%visible.length].id);
}
$('previousScene').onclick=()=>stepScene(-1);
$('nextScene').onclick=()=>stepScene(1);
for(const button of document.querySelectorAll('[data-filter]'))button.onclick=()=>{
  filter=button.dataset.filter;updateFilters();
  const visible=filteredScenes(),item=visible.find(x=>x.id===current?.id)??visible[0];
  if(item)selectScene(item.id);else renderGrid();
};
try{
  const data=window.ATLAS_SCENES;scenes=Array.isArray(data)?data:data.scenes;
  if(!Array.isArray(scenes)||!scenes.length)throw Error('还没有可用的场景。');
  $('navCount').textContent=scenes.length;$('allCount').textContent=scenes.length;
  for(const collection of Object.keys(collectionNames)){
    const count=scenes.filter(item=>collectionOf(item)===collection).length;
    $(collection+'Count').textContent=count;
    document.querySelector('[data-filter="'+collection+'"]').disabled=count===0;
  }
  const params=new URLSearchParams(location.hash.startsWith('#scene=') ? location.hash.slice(1) : location.search),requested=scenes.find(item=>item.id===params.get('scene'));
  const requestedFilter=params.get('collection');
  if(requestedFilter==='all'||Object.hasOwn(collectionNames,requestedFilter))filter=requestedFilter;
  else if(requested)filter=collectionOf(requested);
  if(requested&&filter!=='all'&&collectionOf(requested)!==filter)filter=collectionOf(requested);
  if(!filteredScenes().length)filter='all';
  selectScene((requested??filteredScenes()[0]).id);
}catch(error){$('sceneName').textContent='场景载入失败';$('collectionError').hidden=false;$('collectionError').textContent=error.message;const retry=document.createElement('button');retry.className='error-retry';retry.textContent='重新载入';retry.onclick=()=>location.reload();$('collectionError').append(retry);}

})();
