/** Recreate GPU source canvases from SVG + metadata in online and single-file builds. */
import {generateStaticTexture, validateTexture} from './gpu-generate-static.js';
import {generateGPUExpression} from './gpu-generate-expression.js';

const PART_BASE = 'assets/parts';
const PREBUILT_GLOBAL = '__meraGpuAtlasPrebuilt';
const PREBUILT_VERSION = 1;
let prebuiltUnavailable = false;

async function readAsset(path, signal) {
  signal?.throwIfAborted();
  const embedded = document.getElementById('mera-assets');
  if (embedded) {
    embedded.assetMap ??= JSON.parse(embedded.textContent);
    const value = embedded.assetMap[path];
    if (typeof value !== 'string' || !value) throw new Error(`缺少离线资源 ${path}`);
    return value;
  }
  const response = await fetch(path, {signal});
  if (!response.ok) throw new Error(`HTTP ${response.status} ${path}`);
  return response.text();
}

async function readManifest(path, signal) {
  const text = await readAsset(path, signal);
  const manifest = JSON.parse(text);
  if (manifest?.version !== 1) throw new Error(`不支持的纹理清单版本 ${path}`);
  return {manifest, text};
}

// Must match tools/bundle-gpu-atlas.mjs. Binding the prebuilt payload to the exact
// embedded atlas text rejects stale local texture scripts after any atlas change.
function textFingerprint(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function expressionWork(manifest, prebuilt) {
  if (!manifest.parts || !Array.isArray(manifest.pages)) throw new Error('缺少表情纹理条目');
  const slots = new Set();
  if (!prebuilt) {
    for (const track of [manifest.tracks?.face, manifest.tracks?.eyes]) {
      if (!Array.isArray(track?.frames)) throw new Error('缺少表情图集帧');
      for (const {page, rect} of track.frames) slots.add(`${page}:${rect}`);
    }
  }
  return Object.keys(manifest.parts).length + slots.size;
}

/**
 * The Android fast path serves four pre-rendered expression pages from a local
 * classic script (file:// images themselves taint WebGL). The script is optional:
 * absent, stale, malformed or undecodable payloads silently fall back to runtime
 * generation. Base64 references and the script element are released immediately
 * after their pixels have been copied into canvases used for upload/restoration.
 */
async function loadPrebuiltAtlas(url, manifest, manifestText, signal) {
  if (prebuiltUnavailable) return null;
  signal?.throwIfAborted();
  const script = document.createElement('script');
  let data = null;
  let images = [];
  let success = false;
  try {
    await new Promise((resolve, reject) => {
      script.src = url;
      script.async = true;
      script.dataset.meraGpuAtlas = 'prebuilt';
      script.onload = resolve;
      script.onerror = () => reject(new Error('预烘焙图集脚本不可用'));
      document.head.append(script);
    });
    signal?.throwIfAborted();
    data = window[PREBUILT_GLOBAL];
    if (data?.version !== PREBUILT_VERSION || data.signature !== textFingerprint(manifestText)) {
      throw new Error('预烘焙图集清单签名不一致');
    }
    if (!Array.isArray(data.pages) || data.pages.length !== manifest.pages.length) {
      throw new Error('预烘焙图集页数与清单不一致');
    }
    for (let i = 0; i < data.pages.length; i++) {
      const page = data.pages[i], expected = manifest.pages[i];
      if (!page || page.width !== expected.width || page.height !== expected.height ||
          !/^image\/(?:webp|png|avif)$/i.test(page.type ?? '') ||
          typeof page.data !== 'string' || !page.data) {
        throw new Error('预烘焙图集页参数无效');
      }
    }
    for (const page of data.pages) {
      signal?.throwIfAborted();
      const image = new Image();
      image.src = `data:${page.type};base64,${page.data}`;
      page.data = null;
      await image.decode();
      if (image.naturalWidth !== page.width || image.naturalHeight !== page.height) {
        throw new Error('预烘焙图集页尺寸不符');
      }
      const canvas = document.createElement('canvas');
      canvas.width = page.width;
      canvas.height = page.height;
      const context = canvas.getContext('2d');
      if (!context) {
        canvas.width = canvas.height = 0;
        throw new Error('无法创建预烘焙图集画布');
      }
      context.drawImage(image, 0, 0);
      image.removeAttribute('src');
      page.type = null;
      images.push(canvas);
    }
    success = true;
    return images;
  } catch (error) {
    if (error?.name === 'AbortError' || signal?.aborted) throw error;
    prebuiltUnavailable = true;
    return null;
  } finally {
    if (!success) {
      for (const image of images) image.width = image.height = 0;
      if (Array.isArray(data?.pages)) {
        for (const page of data.pages) {
          if (!page || typeof page !== 'object') continue;
          page.data = null;
          page.type = null;
        }
      }
    }
    try {
      if (window[PREBUILT_GLOBAL] === data) delete window[PREBUILT_GLOBAL];
    } catch {
      window[PREBUILT_GLOBAL] = undefined;
    }
    script.remove();
  }
}

export async function loadGPUAssets(parts, {onProgress, signal, prebuiltAtlasUrl = null} = {}) {
  const [staticSource, expressionSource, sourceManifest] = await Promise.all([
    readManifest('assets/gpu/manifest.json', signal),
    readManifest('assets/expression/atlas.json', signal),
    readAsset(`${PART_BASE}/parts.json`, signal).then(JSON.parse),
  ]);
  const staticManifest = staticSource.manifest;
  const expressionManifest = expressionSource.manifest;
  signal?.throwIfAborted();
  const {viewBox, parts: entries} = sourceManifest;
  if (!staticManifest.parts || !Array.isArray(entries) || !Array.isArray(viewBox) || viewBox.length !== 4) {
    throw new Error('缺少静态部件纹理或 SVG 清单');
  }
  const sourceFiles = new Map(entries.map(({id, file}) => [id, file]));
  const staticParts = [];
  for (const {id} of parts) {
    const entry = staticManifest.parts[id];
    if (entry) {
      const file = sourceFiles.get(id);
      if (typeof file !== 'string' || !/^[\w.-]+\.svg$/i.test(file)) throw new Error(`缺少部件 ${id} 的原始 SVG`);
      staticParts.push({id, entry, file});
    } else if (!expressionManifest.parts?.[id]) {
      throw new Error(`部件 ${id} 缺少纹理条目`);
    }
  }
  const prebuiltImages = prebuiltAtlasUrl
    ? await loadPrebuiltAtlas(prebuiltAtlasUrl, expressionManifest, expressionSource.text, signal)
    : null;
  signal?.throwIfAborted();
  const staticTextures = new Map();
  const expressionTotal = expressionWork(expressionManifest, Boolean(prebuiltImages));
  const total = staticParts.length + expressionTotal;
  onProgress?.(0, total, prebuiltImages ? '准备纹理（预烘焙图集）' : '准备纹理');
  let expression;
  try {
    for (const {id, entry, file} of staticParts) {
      // Let the browser paint the last progress update before decoding a new SVG.
      await new Promise(resolve => setTimeout(resolve, 0));
      const text = await readAsset(`${PART_BASE}/${file}`, signal);
      const asset = await generateStaticTexture(text, entry, {
        id, viewBox, scale: entry.scale ?? staticManifest.scale,
        padding: entry.padding ?? staticManifest.padding, signal,
      });
      staticTextures.set(id, asset);
      onProgress?.(staticTextures.size, total, `部件 ${id}`);
    }
    let last = 0;
    signal?.throwIfAborted();
    expression = await generateGPUExpression(parts, expressionManifest, {signal, prebuiltImages,
      onProgress(done, count, label) {
        signal?.throwIfAborted();
        if (count !== expressionTotal || !Number.isInteger(done) || done < last || done > count) {
          throw new Error('表情图集生成进度与清单不一致');
        }
        if (done === last) return;
        last = done;
        onProgress?.(staticTextures.size + done, total, label);
      },
    });
    signal?.throwIfAborted();
    if (last !== expressionTotal || expression.images.length !== expressionManifest.pages.length) {
      throw new Error('表情图集未完整生成');
    }
    const partTextures = parts.map(({id}) => {
      const asset = staticTextures.get(id) ?? expression.partTextures.get(id);
      validateTexture(asset, asset?.padding, id);
      if (asset.image?.width !== asset.width || asset.image?.height !== asset.height) {
        throw new Error(`部件 ${id} 的纹理画布尺寸不符`);
      }
      return asset;
    });
    return {
      partTextures, expressionManifest, expressionImages: expression.images,
      prebuiltAtlas: Boolean(prebuiltImages),
    };
  } catch (error) {
    // These canvases were never published; drop their backing stores before a retry.
    for (const {image} of staticTextures.values()) image.width = image.height = 0;
    if (expression) {
      for (const image of expression.images) image.width = image.height = 0;
      for (const {image} of expression.partTextures.values()) image.width = image.height = 0;
    } else {
      for (const image of prebuiltImages ?? []) image.width = image.height = 0;
    }
    throw error;
  }
}
