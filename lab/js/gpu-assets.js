/** Recreate GPU source canvases from SVG + metadata in online and single-file builds. */
import {generateStaticTexture, validateTexture} from './gpu-generate-static.js';
import {generateGPUExpression} from './gpu-generate-expression.js';

const PART_BASE = 'assets/parts';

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
  const manifest = JSON.parse(await readAsset(path, signal));
  if (manifest?.version !== 1) throw new Error(`不支持的纹理清单版本 ${path}`);
  return manifest;
}

function expressionWork(manifest) {
  if (!manifest.parts || !Array.isArray(manifest.pages)) throw new Error('缺少表情纹理条目');
  const slots = new Set();
  for (const track of [manifest.tracks?.face, manifest.tracks?.eyes]) {
    if (!Array.isArray(track?.frames)) throw new Error('缺少表情图集帧');
    for (const {page, rect} of track.frames) slots.add(`${page}:${rect}`);
  }
  return Object.keys(manifest.parts).length + slots.size;
}

export async function loadGPUAssets(parts, {onProgress, signal} = {}) {
  const [staticManifest, expressionManifest, sourceManifest] = await Promise.all([
    readManifest('assets/gpu/manifest.json', signal),
    readManifest('assets/expression/atlas.json', signal),
    readAsset(`${PART_BASE}/parts.json`, signal).then(JSON.parse),
  ]);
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
  const staticTextures = new Map();
  const expressionTotal = expressionWork(expressionManifest);
  const total = staticParts.length + expressionTotal;
  onProgress?.(0, total, '准备纹理');
  let expression;
  try {
    for (const {id, entry, file} of staticParts) {
      // Let the browser paint the last progress update before decoding a new SVG.
      await new Promise(resolve => setTimeout(resolve, 0));
      const text = await readAsset(`${PART_BASE}/${file}`, signal);
      const asset = await generateStaticTexture(text, entry, {
        id, viewBox, scale: staticManifest.scale, padding: entry.padding ?? staticManifest.padding, signal,
      });
      staticTextures.set(id, asset);
      onProgress?.(staticTextures.size, total, `部件 ${id}`);
    }
    let last = 0;
    signal?.throwIfAborted();
    expression = await generateGPUExpression(parts, expressionManifest, {signal,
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
    return {partTextures, expressionManifest, expressionImages: expression.images};
  } catch (error) {
    // These canvases were never published; drop their backing stores before a retry.
    for (const {image} of staticTextures.values()) image.width = image.height = 0;
    if (expression) {
      for (const image of expression.images) image.width = image.height = 0;
      for (const {image} of expression.partTextures.values()) image.width = image.height = 0;
    }
    throw error;
  }
}
