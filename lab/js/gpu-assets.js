/** 加载网络与离线包中的 WebGL 纹理。解码图像只用于上传，不挂载到页面。 */
const PART_BASE = 'assets/gpu';
const EXPRESSION_BASE = 'assets/expression';

function embeddedAsset(path) {
  const embedded = document.getElementById('mera-assets');
  if (!embedded) return null;
  embedded.assetMap ??= JSON.parse(embedded.textContent);
  const value = embedded.assetMap[path];
  if (typeof value !== 'string' || !value) throw new Error(`缺少离线资源 ${path}`);
  return value;
}

async function fetchAsset(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`HTTP ${response.status} ${path}`);
  return response;
}

async function readManifest(path) {
  const text = embeddedAsset(path) ?? await (await fetchAsset(path)).text();
  const manifest = JSON.parse(text);
  if (manifest?.version !== 1) throw new Error(`不支持的纹理清单版本 ${path}`);
  return manifest;
}

async function decodeImage(base, {file, width, height}) {
  if (typeof file !== 'string' || !/^[\w.-]+\.png$/i.test(file) ||
      !Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`纹理条目无效 ${base}/${file}`);
  }
  const path = `${base}/${file}`;
  const embedded = embeddedAsset(path);
  const objectURL = embedded === null ? URL.createObjectURL(await (await fetchAsset(path)).blob()) : null;
  const image = new Image();
  image.src = objectURL ?? (embedded.startsWith('data:') ? embedded : `data:image/png;base64,${embedded}`);
  try {
    try {
      await image.decode();
    } catch {
      throw new Error(`纹理解码失败 ${path}`);
    }
    if (image.naturalWidth !== width || image.naturalHeight !== height) throw new Error(`纹理尺寸不符 ${path}`);
    return image;
  } finally {
    // 保留已解码的 image，供上下文恢复时重新上传。
    if (objectURL) URL.revokeObjectURL(objectURL);
  }
}

export async function loadGPUAssets(parts) {
  const [staticManifest, expressionManifest] = await Promise.all([
    readManifest(`${PART_BASE}/manifest.json`),
    readManifest(`${EXPRESSION_BASE}/atlas.json`),
  ]);
  if (!staticManifest.parts || !expressionManifest.parts || !Array.isArray(expressionManifest.pages)) {
    throw new Error('纹理清单缺少部件或图集页');
  }
  const [partTextures, expressionImages] = await Promise.all([
    Promise.all(parts.map(async part => {
      const staticEntry = staticManifest.parts[part.id];
      const entry = staticEntry ?? expressionManifest.parts[part.id];
      const bounds = entry?.bounds;
      if (!bounds || !['x', 'y', 'w', 'h'].every(key => Number.isFinite(bounds[key])) || bounds.w <= 0 || bounds.h <= 0) {
        throw new Error(`部件 ${part.id} 缺少有效纹理范围`);
      }
      const image = await decodeImage(staticEntry ? PART_BASE : EXPRESSION_BASE, entry);
      const padding = entry.padding ?? (staticEntry ? staticManifest.padding : expressionManifest.padding);
      return {...entry, image, padding};
    })),
    Promise.all(expressionManifest.pages.map(page => decodeImage(EXPRESSION_BASE, page))),
  ]);
  return {partTextures, expressionManifest, expressionImages};
}
