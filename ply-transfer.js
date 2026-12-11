(() => {
'use strict';
/* The companion script holds this scene's original compressed bytes. */
async function readLocalPointCloud(url) {
  const payload = await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const file = new URL(url, document.baseURI);
    file.pathname += '.js';
    script.src = file.href;
    script.onload = () => {
      const encoded = script.pointCloudData;
      delete script.pointCloudData;
      script.remove();
      if (typeof encoded === 'string') resolve(encoded);
      else reject(new Error('点云数据不完整'));
    };
    script.onerror = () => {
      script.remove();
      reject(new Error('无法读取场景点云，请确认离线包已完整解压。'));
    };
    document.head.appendChild(script);
  });
  let bytes;
  if (typeof Uint8Array.fromBase64 === 'function') {
    bytes = Uint8Array.fromBase64(payload);
  } else {
    const binary = atob(payload);
    bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}

// Lossless transport only: gzip and PSH1 byte lanes decode to the original complete PLY.
const MAX_BYTES = 512 * 1024 * 1024;
function restoreByteLanes(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 4 || bytes[0] !== 80 || bytes[1] !== 83 || bytes[2] !== 72 || bytes[3] !== 49) return buffer;
  if (bytes.length < 14) throw Error('点云文件不完整，请重新下载。');
  const view = new DataView(buffer);
  const headerLength = view.getUint32(4, true), count = view.getUint32(8, true), stride = view.getUint16(12, true);
  const bodyLength = count * stride, outputLength = headerLength + bodyLength;
  if (!stride || headerLength < 16 || headerLength > 1024 * 1024 || outputLength > MAX_BYTES || bytes.length !== outputLength + 14) throw Error('点云文件格式无效。');
  const output = new Uint8Array(outputLength);
  output.set(bytes.subarray(14, 14 + headerLength));
  for (let lane = 0; lane < stride; lane++) {
    let source = 14 + headerLength + lane * count;
    for (let target = headerLength + lane; target < outputLength; target += stride) output[target] = bytes[source++];
  }
  return output.buffer;
}
async function decodePlyPayload(buffer) {
  if (buffer.byteLength > MAX_BYTES) throw Error('点云超过 512 MB 上限。');
  const header = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  if (header[0] !== 0x1f || header[1] !== 0x8b) return restoreByteLanes(buffer);
  if (typeof DecompressionStream === 'undefined') throw Error('请使用支持解压的新版浏览器。');
  const reader = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw Error('点云超过 512 MB 上限。');
      chunks.push(value);
    }
  } catch (error) { await reader.cancel(); throw error; }
  const decoded = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { decoded.set(chunk, offset); offset += chunk.byteLength; }
  return restoreByteLanes(decoded.buffer);
}

function bindPlyDownload(anchor, url, filename, decodedBuffer = null) {
  const compressed = /\.ply(?:\.shuf)?\.gz(?:$|\?)/i.test(String(url));
  anchor.href = compressed ? '#download-ply' : url;
  anchor.download = filename + (compressed ? '.gz' : '');
  anchor.removeAttribute('aria-busy');
  anchor.title = '';
  const label = anchor.id === 'downloadPly' ? '下载 PLY ↗' : '下载 PLY ↙';
  anchor.textContent = label;
  if (!compressed) { anchor.onclick = null; return; }
  let busy = false;
  const handler = async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    anchor.textContent = '准备下载…';
    anchor.setAttribute('aria-busy', 'true');
    try {
      let buffer = decodedBuffer;
      if (!buffer) {
        buffer = await readPly(url);
      }
      const blobURL = URL.createObjectURL(new Blob([buffer], {type:'application/octet-stream'}));
      const save = document.createElement('a');
      save.href = blobURL; save.download = filename;
      document.body.append(save); save.click(); save.remove();
      setTimeout(() => URL.revokeObjectURL(blobURL), 60000);
      if (anchor.onclick === handler) anchor.textContent = label;
    } catch (error) {
      if (anchor.onclick === handler) { anchor.textContent = '重试下载 PLY ↙'; anchor.title = error.message; }
    } finally {
      busy = false;
      if (anchor.onclick === handler) anchor.removeAttribute('aria-busy');
    }
  };
  anchor.onclick = handler;
}

async function readPly(url) {
  return decodePlyPayload(await readLocalPointCloud(url));
}
window.PlyTransfer = { readPly, bindPlyDownload };
})();
