(() => {
'use strict';
/** Dependency-free PLY point reader. Coordinates stay in the file's frame. */
const TYPES = {
  char: [1, 'getInt8', true], int8: [1, 'getInt8', true],
  uchar: [1, 'getUint8', true], uint8: [1, 'getUint8', true],
  short: [2, 'getInt16', true], int16: [2, 'getInt16', true],
  ushort: [2, 'getUint16', true], uint16: [2, 'getUint16', true],
  int: [4, 'getInt32', true], int32: [4, 'getInt32', true],
  uint: [4, 'getUint32', true], uint32: [4, 'getUint32', true],
  float: [4, 'getFloat32', false], float32: [4, 'getFloat32', false],
  double: [8, 'getFloat64', false], float64: [8, 'getFloat64', false],
};
const MAX_BYTES = 512 * 1024 * 1024;
const MAX_HEADER = 1024 * 1024;
const MAX_POINTS = 10_000_000;
function fail(message) { throw new Error(`PLY：${message}`); }
function typeOf(name) { const type = TYPES[name]; if (!type) fail(`不支持的数据类型 ${name}`); return type; }

function parsePLY(buffer) {
  if (!(buffer instanceof ArrayBuffer)) fail('需要 ArrayBuffer 文件数据');
  if (buffer.byteLength > MAX_BYTES) fail('文件超过 512 MB，请先简化点云');
  const bytes = new Uint8Array(buffer);
  let headerEnd = -1, lineStart = 0;
  // Locate a complete end_header line without interpreting binary payload as text.
  for (let i = 0; i < Math.min(bytes.length, MAX_HEADER); i++) {
    if (bytes[i] !== 10) continue;
    let end = i;
    if (end > lineStart && bytes[end - 1] === 13) end--;
    const line = new TextDecoder().decode(bytes.subarray(lineStart, end));
    if (line.trim() === 'end_header') { headerEnd = i + 1; break; }
    lineStart = i + 1;
  }
  if (headerEnd < 0) fail('未找到完整文件头（end_header），或文件头过大');
  const lines = new TextDecoder().decode(bytes.subarray(0, headerEnd)).split(/\r?\n/);
  if (lines.shift().trim() !== 'ply') fail('文件不是 PLY 格式');
  let format = null, current = null;
  const elements = [];
  for (const raw of lines) {
    const words = raw.trim().split(/\s+/);
    if (!words[0] || words[0] === 'comment' || words[0] === 'obj_info' || words[0] === 'end_header') continue;
    if (words[0] === 'format') {
      if (format || words.length !== 3 || words[2] !== '1.0') fail('文件格式声明无效');
      format = words[1];
      if (!['ascii', 'binary_little_endian', 'binary_big_endian'].includes(format)) fail(`不支持 ${format}`);
    } else if (words[0] === 'element') {
      const count = Number(words[2]);
      if (words.length !== 3 || !/^\d+$/.test(words[2]) || !Number.isSafeInteger(count) || count > 100_000_000) fail('element 数量无效');
      current = { name: words[1], count, properties: [] };
      elements.push(current);
    } else if (words[0] === 'property') {
      if (!current) fail('property 必须位于 element 之后');
      let property;
      if (words[1] === 'list') {
        if (words.length !== 5) fail('list 属性声明无效');
        const countType = typeOf(words[2]);
        if (!countType[2]) fail('list 长度必须使用整数类型');
        property = { name: words[4], type: typeOf(words[3]), countType };
      } else {
        if (words.length !== 3) fail('标量属性声明无效');
        property = { name: words[2], type: typeOf(words[1]) };
      }
      if (current.properties.some(p => p.name === property.name)) fail(`属性重复：${property.name}`);
      current.properties.push(property);
    } else fail(`未知文件头语句：${words[0]}`);
  }
  if (!format) fail('缺少 format 声明');
  const vertexElements = elements.filter(e => e.name === 'vertex');
  if (vertexElements.length !== 1) fail('需要恰好一个 vertex 元素');
  const vertex = vertexElements[0], count = vertex.count;
  if (count < 1) fail('点云没有顶点');
  if (count > MAX_POINTS) fail('点数超过 1000 万，请先简化点云');
  const indices = Object.fromEntries(vertex.properties.map((p, i) => [p.name, i]));
  for (const axis of ['x', 'y', 'z']) {
    if (indices[axis] === undefined || vertex.properties[indices[axis]].countType) fail(`缺少标量坐标 ${axis}`);
  }
  const colorNames = ['red','green','blue'].every(n => indices[n] !== undefined) ? ['red','green','blue']
    : ['r','g','b'].every(n => indices[n] !== undefined) ? ['r','g','b'] : null;
  if (colorNames && colorNames.some(n => vertex.properties[indices[n]].countType)) fail('RGB 颜色必须是标量');
  const hasFrame = indices.frame_id !== undefined;
  if (hasFrame && vertex.properties[indices.frame_id].countType) fail('frame_id 必须是标量');
  // Establish a minimum payload size before allocating large output arrays.
  if (format !== 'ascii') {
    const minimumBytes = elements.reduce((sum,e) => sum + e.count * e.properties.reduce((s,p) => s+(p.countType || p.type)[0],0),0);
    if (buffer.byteLength-headerEnd < minimumBytes) fail('二进制数据被截断，与声明的点数不符');
  } else if (buffer.byteLength-headerEnd < count*5) fail('ASCII 数据过短，与声明的点数不符');
  const positions = new Float32Array(count*3), colors = new Uint8Array(count*3);
  const frameIds = hasFrame ? new Float32Array(count) : null;
  const floatingColor = colorNames && colorNames.some(n => !vertex.properties[indices[n]].type[2]);
  const floatColors = floatingColor ? new Float32Array(count*3) : null;
  if (!colorNames) colors.fill(210);
  const minimum = [Infinity, Infinity, Infinity], maximum = [-Infinity, -Infinity, -Infinity];
  let frameMax = hasFrame ? 0 : null, colorMin = Infinity, colorMax = -Infinity;
  let offset = headerEnd;
  const view = new DataView(buffer), little = format === 'binary_little_endian';
  let text = null, textOffset = 0;
  if (format === 'ascii') text = new TextDecoder().decode(bytes.subarray(headerEnd));
  function scalar(type) {
    if (text !== null) {
      while (textOffset < text.length && /\s/.test(text[textOffset])) textOffset++;
      if (textOffset >= text.length) fail('ASCII 数据被截断');
      const start = textOffset;
      while (textOffset < text.length && !/\s/.test(text[textOffset])) textOffset++;
      const token = text.slice(start,textOffset);
      // Number('0x...') is accepted by JS but is not a valid PLY ASCII number.
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) fail(`无效数值 ${token.slice(0,24)}`);
      const value = Number(token);
      if (!Number.isFinite(value) || (type[2] && !Number.isInteger(value))) fail('属性数值无效');
      return value;
    }
    if (offset + type[0] > buffer.byteLength) fail('二进制数据被截断');
    const value = view[type[1]](offset, little);
    offset += type[0];
    return value;
  }
  const values = new Float64Array(vertex.properties.length);
  for (const element of elements) {
    const isVertex = element === vertex;
    for (let row = 0; row < element.count; row++) {
      for (let p = 0; p < element.properties.length; p++) {
        const property = element.properties[p];
        if (property.countType) {
          const length = scalar(property.countType);
          if (!Number.isSafeInteger(length) || length < 0 || length > MAX_BYTES) fail('list 属性长度无效');
          if (text === null) {
            const skip = length * property.type[0];
            if (offset + skip > buffer.byteLength) fail('list 数据被截断');
            offset += skip;
          } else for (let k=0;k<length;k++) scalar(property.type);
        } else {
          const value = scalar(property.type);
          if (isVertex) values[p] = value;
        }
      }
      if (!isVertex) continue;
      for (let axis=0;axis<3;axis++) {
        const value = values[indices[['x','y','z'][axis]]];
        if (!Number.isFinite(value) || Math.abs(value)>3.4028234663852886e38) fail(`第 ${row+1} 个点含无效坐标`);
        positions[row*3+axis]=value;
        minimum[axis]=Math.min(minimum[axis],value);
        maximum[axis]=Math.max(maximum[axis],value);
      }
      if (colorNames) for (let channel=0;channel<3;channel++) {
        const value=values[indices[colorNames[channel]]];
        if (!Number.isFinite(value)) fail(`第 ${row+1} 个点含无效颜色`);
        if (floatColors) {
          floatColors[row*3+channel]=value;
          colorMin=Math.min(colorMin,value);colorMax=Math.max(colorMax,value);
        } else colors[row*3+channel]=Math.round(Math.min(255,Math.max(0,value)));
      }
      if (frameIds) {
        const value=values[indices.frame_id];
        if (!Number.isSafeInteger(value) || value<0 || value>16_777_216) fail('frame_id 必须为 0 到 16777216 的整数');
        frameIds[row]=value;frameMax=Math.max(frameMax,value);
      }
    }
  }
  if (floatColors) {
    const scale=colorMin>=0 && colorMax<=1 ? 255 : 1;
    for(let i=0;i<colors.length;i++) colors[i]=Math.round(Math.min(255,Math.max(0,floatColors[i]*scale)));
  }
  return {positions,colors,frameIds,count,frameMax,bounds:{min:minimum,max:maximum},format,hasColors:!!colorNames};
}

const $ = id => document.getElementById(id);
const canvas = $('canvas');
const gl = canvas.getContext('webgl', { antialias: true, alpha: false, preserveDrawingBuffer: false });
const state = { cloud:null, current:null, loading:0, theta:0, phi:.13, distance:3, radius:1,
  center:new Float32Array(3), target:new Float32Array(3), frame:Infinity, pointSize:2, bg:'black',
  playing:false, lastFrameTime:0, lastTime:0, needsDraw:true, histogram:null, lastLoad:null, frameFps:8, subjectFit:null };
let gpu=null;
const formatNumber = n => new Intl.NumberFormat('zh-CN').format(n);
const clamp = (n,a,b) => Math.max(a,Math.min(b,n));
function showStatus(text) { $('statusText').textContent=text; $('status').hidden=false; $('errorBox').hidden=true; }
function showError(error) { $('status').hidden=true; $('errorText').textContent=error?.message||String(error); $('errorBox').hidden=false; document.body.dataset.state='error'; }
function shader(type,source) { const s=gl.createShader(type); gl.shaderSource(s,source); gl.compileShader(s); if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s)); return s; }
function initGPU() {
  if(!gl) throw Error('当前浏览器无法使用 WebGL。请启用硬件加速，或换用支持 WebGL 的浏览器。');
  const program=gl.createProgram();
  gl.attachShader(program,shader(gl.VERTEX_SHADER,`attribute vec3 aPosition; attribute vec3 aColor; attribute float aFrame;
    uniform mat4 uMatrix; uniform vec3 uCenter; uniform float uPointSize; uniform float uFrame;
    varying vec3 vColor; void main(){ vec3 p=vec3(aPosition.x,-aPosition.y,-aPosition.z)-uCenter;
    gl_Position=uMatrix*vec4(p,1.0); gl_PointSize=uPointSize;
    if(aFrame>uFrame){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=0.;} vColor=aColor; }`));
  gl.attachShader(program,shader(gl.FRAGMENT_SHADER,`precision mediump float; varying vec3 vColor;
    void main(){ vec2 q=gl_PointCoord-.5; if(dot(q,q)>.25) discard; gl_FragColor=vec4(vColor,1.); }`));
  gl.linkProgram(program); if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL);
  gpu={program, buffers:[], aPosition:gl.getAttribLocation(program,'aPosition'),aColor:gl.getAttribLocation(program,'aColor'),aFrame:gl.getAttribLocation(program,'aFrame'),
    uMatrix:gl.getUniformLocation(program,'uMatrix'),uCenter:gl.getUniformLocation(program,'uCenter'),uPointSize:gl.getUniformLocation(program,'uPointSize'),uFrame:gl.getUniformLocation(program,'uFrame')};
}
function uploadAttribute(location,data,size,type,normalized=false){const b=gl.createBuffer();gpu.buffers.push(b);gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,data,gl.STATIC_DRAW);gl.enableVertexAttribArray(location);gl.vertexAttribPointer(location,size,type,normalized,0,0);}
function setCloud(cloud,label,filename,url=null,decodedBuffer=null) {
  if(!cloud.count)throw Error('PLY 中没有可显示的点。');
  for(const b of gpu.buffers)gl.deleteBuffer(b);gpu.buffers=[];
  uploadAttribute(gpu.aPosition,cloud.positions,3,gl.FLOAT);
  uploadAttribute(gpu.aColor,cloud.colors,3,gl.UNSIGNED_BYTE,true);
  if(cloud.frameIds) uploadAttribute(gpu.aFrame,cloud.frameIds,1,gl.FLOAT);
  else {gl.disableVertexAttribArray(gpu.aFrame);gl.vertexAttrib1f(gpu.aFrame,0);}
  state.cloud=cloud; state.playing=false; state.histogram=null;
  if(cloud.frameIds){state.histogram=new Uint32Array(cloud.frameMax+1);for(const id of cloud.frameIds)state.histogram[id]++;for(let i=1;i<state.histogram.length;i++)state.histogram[i]+=state.histogram[i-1];}
  state.frame=cloud.frameIds?cloud.frameMax:0;
  $('viewTitle').textContent=label;$('totalPoints').textContent=formatNumber(cloud.count);
  $('frameSection').hidden=!cloud.frameIds;$('frameRange').max=String(cloud.frameMax||0);$('frameRange').value=String(state.frame);
  $('downloadPly').hidden=!url;if(url)window.PlyTransfer.bindPlyDownload($('downloadPly'),url,filename,decodedBuffer);
  $('status').hidden=true;$('errorBox').hidden=true;document.body.dataset.state='ready';
  updateFrame();fit('subject');
  $('renderInfo').textContent='RGB · 全部点';
}
function sampleFit(mode) {
  const cloud=state.cloud;if(!cloud)return;
  const hinted=state.subjectFit;
  if(mode==='subject'&&hinted&&Array.isArray(hinted.center)&&hinted.center.length===3&&hinted.center.every(Number.isFinite)&&Number.isFinite(hinted.radius)&&hinted.radius>0){
    const [x,y,z]=hinted.center;
    return{center:[x,-y,-z],radius:Math.max(hinted.radius,1e-5)};
  }
  const step=Math.max(1,Math.floor(cloud.count/50000));const sample=[];
  for(let i=0;i<cloud.count;i+=step){if(mode==='subject'&&cloud.frameIds&&cloud.frameIds[i]!==0)continue;sample.push([cloud.positions[i*3],-cloud.positions[i*3+1],-cloud.positions[i*3+2]]);}
  if(!sample.length){for(let i=0;i<cloud.count;i+=step)sample.push([cloud.positions[i*3],-cloud.positions[i*3+1],-cloud.positions[i*3+2]]);}
  const median=axis=>{const a=sample.map(p=>p[axis]).sort((a,b)=>a-b);return a[Math.floor(a.length*.5)];};
  const center=[median(0),median(1),median(2)];
  const distances=sample.map(p=>Math.hypot(p[0]-center[0],p[1]-center[1],p[2]-center[2])).sort((a,b)=>a-b);
  let radius=distances[Math.min(distances.length-1,Math.floor(distances.length*(mode==='all'?1:.90)))];
  if(mode==='all'){
    // Full fit includes every point rather than only the display-camera sample.
    radius=0;for(let i=0;i<cloud.count;i++)radius=Math.max(radius,Math.hypot(cloud.positions[i*3]-center[0],-cloud.positions[i*3+1]-center[1],-cloud.positions[i*3+2]-center[2]));
  }
  return{center,radius:Math.max(radius,1e-5)};
}
function fit(mode='subject') {
  const result=sampleFit(mode);if(!result)return;
  state.center.set(result.center);state.radius=result.radius;state.target.fill(0);state.theta=0;state.phi=.13;
  const aspect=Math.max(.2,canvas.clientWidth/canvas.clientHeight);const halfAngle=Math.atan(Math.tan(Math.PI/6)*Math.min(1,aspect));
  state.distance=state.radius/Math.sin(halfAngle)*1.13;
  $('viewHint').textContent=mode==='all'?'全景 · 包含完整点云范围':'相对尺度 · 完整点云';state.needsDraw=true;
}
function updateFrame(){const total=state.cloud?.count||0;const shown=state.histogram?state.histogram[state.frame]:total;$('visiblePoints').textContent=formatNumber(shown);$('frameValue').textContent=`${state.frame+1} / ${(state.cloud?.frameMax||0)+1}`;$('frameRange').value=String(state.frame);$('playFrames').textContent=state.playing?'暂停':'播放累积';state.needsDraw=true;}
function norm(v){const l=Math.hypot(...v)||1;return v.map(n=>n/l);}function cross(a,b){return[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];}function dot(a,b){return a[0]*b[0]+a[1]*b[1]+a[2]*b[2];}
function cameraBasis(){const c=Math.cos(state.phi),s=Math.sin(state.phi);const back=[Math.sin(state.theta)*c,s,Math.cos(state.theta)*c];const right=norm(cross([0,1,0],back));return{back,right,up:cross(back,right)};}
function multiply(a,b){const out=new Float32Array(16);for(let c=0;c<4;c++)for(let r=0;r<4;r++)for(let k=0;k<4;k++)out[c*4+r]+=a[k*4+r]*b[c*4+k];return out;}
function render(){
  const dpr=Math.min(window.devicePixelRatio||1,2);const w=Math.max(1,Math.round(canvas.clientWidth*dpr)),h=Math.max(1,Math.round(canvas.clientHeight*dpr));if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
  gl.viewport(0,0,w,h);const bg=state.bg==='light'?[.78,.78,.78]:state.bg==='black'?[.047,.063,.047]:[.055,.077,.1];gl.clearColor(...bg,1);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);if(!state.cloud)return;
  const {back,right,up}=cameraBasis();const eye=state.target.map((v,i)=>v+back[i]*state.distance);
  const view=new Float32Array([right[0],up[0],back[0],0,right[1],up[1],back[1],0,right[2],up[2],back[2],0,-dot(right,eye),-dot(up,eye),-dot(back,eye),1]);
  const f=1/Math.tan(Math.PI/6),near=Math.max(state.radius*1e-5,state.distance*.00005),far=Math.max(state.distance+state.radius*100,state.radius*1000);const range=1/(near-far);
  const projection=new Float32Array([f/(w/h),0,0,0,0,f,0,0,0,0,(far+near)*range,-1,0,0,2*far*near*range,0]);
  gl.uniformMatrix4fv(gpu.uMatrix,false,multiply(projection,view));gl.uniform3fv(gpu.uCenter,state.center);gl.uniform1f(gpu.uPointSize,state.pointSize*dpr);gl.uniform1f(gpu.uFrame,state.frame+.01);gl.drawArrays(gl.POINTS,0,state.cloud.count);
}
function tick(time){const dt=Math.min(50,time-(state.lastTime||time));state.lastTime=time;if($('autoRotate').checked&&state.cloud){state.theta+=dt*.00018;state.needsDraw=true;}if(state.playing){const interval=1000/state.frameFps;const steps=Math.floor((time-state.lastFrameTime)/interval);if(steps>0){state.lastFrameTime+=steps*interval;state.frame=Math.min(state.frame+steps,state.cloud.frameMax);if(state.frame>=state.cloud.frameMax)state.playing=false;updateFrame();}}if(state.needsDraw&&gpu){render();state.needsDraw=false;}requestAnimationFrame(tick);}
const rootURL = new URL('../', location.href);
function scenePlyURL(path) {
  if (typeof path !== 'string' || !path.trim()) throw Error('此场景尚未提供 PLY 文件。');
  const url = new URL(path, rootURL);
  if (url.origin !== location.origin || !url.pathname.startsWith(rootURL.pathname) || !/\.ply(?:\.shuf)?(?:\.gz)?$/i.test(url.pathname) || url.username || url.password || url.search || url.hash) {
    throw Error('点云路径必须指向本站的 PLY 文件。');
  }
  return url;
}
async function boot() {
  state.lastLoad = boot;
  const ticket = ++state.loading;
  showStatus('正在读取场景信息…');
  document.body.dataset.state = 'loading';
  const manifest = window.ATLAS_SCENES;
  const scenes = Array.isArray(manifest) ? manifest : manifest?.scenes;
  if (!Array.isArray(scenes)) throw Error('场景列表格式无效。');
  const sceneId = new URLSearchParams(location.search).get('scene');
  const item = scenes.find(scene => scene.id === sceneId);
  if (!item) throw Error('未找到这个场景，请返回场景列表重新选择。');
  const url = scenePlyURL(item.ply);
  state.current = item.id;
  state.frameFps = Number.isFinite(item.fps)&&item.fps>0?item.fps:8;
  state.subjectFit = item.subjectFit || null;
  state.bg = item.viewerBackground === 'light' ? 'light' : 'black';
  $('viewTitle').textContent = item.name || item.id;
  document.title = `${item.name || item.id} · 交互点云`;
  $('totalPoints').textContent = item.points ? formatNumber(item.points) : '—';
  // Resolve the manifest first so the download remains available without WebGL.
  window.PlyTransfer.bindPlyDownload($('downloadPly'),url.href,`${item.id}.ply`);
  $('downloadPly').hidden = false;
  if (!gpu) { initGPU(); requestAnimationFrame(tick); }
  showStatus('正在载入完整点云…');
  const buffer = await window.PlyTransfer.readPly(url.href);
  if (ticket !== state.loading) return;
  showStatus('正在解析点云…');
  await new Promise(resolve => requestAnimationFrame(resolve));
  const cloud = parsePLY(buffer);
  if (ticket !== state.loading) return;
  setCloud(cloud, item.name || item.id, `${item.id}.ply`, url.href, buffer);
}
function pan(dx,dy){const {right,up}=cameraBasis();const scale=2*state.distance*Math.tan(Math.PI/6)/Math.max(1,canvas.clientHeight);for(let i=0;i<3;i++)state.target[i]+=(-right[i]*dx+up[i]*dy)*scale;state.needsDraw=true;}
const pointers=new Map();let gesture=null;
canvas.addEventListener('pointerdown',e=>{canvas.setPointerCapture(e.pointerId);pointers.set(e.pointerId,{x:e.clientX,y:e.clientY,button:e.button});gesture=null;});
canvas.addEventListener('pointermove',e=>{if(!pointers.has(e.pointerId))return;const previous=pointers.get(e.pointerId);pointers.set(e.pointerId,{x:e.clientX,y:e.clientY,button:previous.button});if(pointers.size>=2){const a=[...pointers.values()].slice(0,2),g={x:(a[0].x+a[1].x)/2,y:(a[0].y+a[1].y)/2,d:Math.hypot(a[0].x-a[1].x,a[0].y-a[1].y)};if(gesture){pan(g.x-gesture.x,g.y-gesture.y);state.distance=clamp(state.distance*gesture.d/Math.max(1,g.d),state.radius*.001,state.radius*10000);}gesture=g;}else{const dx=e.clientX-previous.x,dy=e.clientY-previous.y;if(previous.button===2||previous.button===1||e.shiftKey)pan(dx,dy);else{state.theta-=dx*.006;state.phi=clamp(state.phi+dy*.006,-Math.PI/2+.01,Math.PI/2-.01);}}state.needsDraw=true;});
for(const type of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(type,e=>{pointers.delete(e.pointerId);gesture=null;});
canvas.addEventListener('contextmenu',e=>e.preventDefault());canvas.addEventListener('wheel',e=>{e.preventDefault();state.distance=clamp(state.distance*Math.exp(clamp(e.deltaY,-300,300)*.001),state.radius*.001,state.radius*10000);state.needsDraw=true;},{passive:false});canvas.addEventListener('dblclick',()=>fit('subject'));
canvas.addEventListener('keydown',e=>{if(e.key==='Home'||e.key==='r'){fit('subject');e.preventDefault();}if(e.key==='+'||e.key==='='){state.distance*=.9;state.needsDraw=true;}if(e.key==='-'){state.distance*=1.1;state.needsDraw=true;}});
$('retryButton').onclick=()=>location.reload();
$('pointSize').oninput=e=>{state.pointSize=Number(e.target.value);$('pointSizeValue').textContent=state.pointSize.toFixed(2).replace(/0$/,'')+' px';state.needsDraw=true;};$('frameRange').oninput=e=>{state.playing=false;state.frame=Number(e.target.value);updateFrame();};$('playFrames').onclick=()=>{if(!state.cloud?.frameIds)return;state.playing=!state.playing;if(state.playing&&state.frame>=state.cloud.frameMax)state.frame=0;state.lastFrameTime=performance.now();updateFrame();};
$('resetView').onclick=()=>fit('subject');$('fitSubject').onclick=()=>fit('subject');$('fitAll').onclick=()=>fit('all');
new ResizeObserver(()=>{state.needsDraw=true;}).observe(canvas);
canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();showError(Error('显卡上下文已重置，请刷新页面重新载入。'));gpu=null;});
boot().catch(showError);

})();
