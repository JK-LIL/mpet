import {bindExpression} from './svg-expression.js';

const SVG = 'http://www.w3.org/2000/svg';
const FACE_IDS = ['face', 'face-pout'];
const EYE_IDS = ['eyes-open', 'eyes-pout', 'eyes-closed'];
const IDS = [...FACE_IDS, ...EYE_IDS];
const BATCH = 6;

// 与离线表情图集使用同一个采样参数：drop 是该闭合度下可达下落量的比例。
function poseInputs(face, closure, drop) {
  const inverseSmooth = t => 0.5 - Math.sin(Math.asin(1 - 2 * t) / 3);
  const t = Math.min(1, closure / 0.4);
  const maxDrop = t * t * (3 - 2 * t);
  const naturalDrop = drop > 0 && closure > 0;
  return {
    forceStatic: true,
    P: {expressionPreview: face, eyePreview: naturalDrop ? Math.max(0, closure - 0.4 * inverseSmooth(drop * maxDrop)) : closure},
    mood: {poutBlink: naturalDrop ? inverseSmooth(closure) : 0},
  };
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw new DOMException('已取消生成表情纹理', 'AbortError');
}

function makeSurface(width, height) {
  const image = document.createElement('canvas');
  image.width = width;
  image.height = height;
  const ctx = image.getContext('2d');
  if (!ctx) throw new Error('无法创建表情纹理画布');
  return {image, ctx};
}

function makeSource(parts, scale) {
  const svg = document.createElementNS(SVG, 'svg');
  // 保留 Inkscape 图层属性所需的命名空间，避免 XMLSerializer 解析失败。
  svg.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:inkscape', 'http://www.inkscape.org/namespaces/inkscape');
  const art = document.createElementNS(SVG, 'g');
  // 保留导出器的整幅 viewport 与像素网格，避免逐帧缩小 SVG viewport 后滤镜和抗锯齿偏移。
  const boxes = parts.map(({bounds}) => bounds);
  const x = Math.floor(Math.min(...boxes.map(b => b.x))) - 16;
  const y = Math.floor(Math.min(...boxes.map(b => b.y))) - 16;
  const w = Math.ceil(Math.max(...boxes.map(b => b.x + b.w))) + 16 - x;
  const h = Math.ceil(Math.max(...boxes.map(b => b.y + b.h))) + 16 - y;
  const width = Math.ceil(w * scale), height = Math.ceil(h * scale);
  svg.setAttribute('viewBox', `${x} ${y} ${w} ${h}`);
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  svg.setAttribute('preserveAspectRatio', 'none');
  const items = parts.map(({id, group, defs}) => {
    const groupCopy = group.cloneNode(true);
    const defsCopy = defs.cloneNode(true);
    svg.append(defsCopy);
    art.append(groupCopy);
    return {id, part: {group: groupCopy, defs: defsCopy}};
  });
  svg.append(art);
  return {svg, items, crop(bounds, width, height) {
    const left = Math.round((bounds[0] - x) * this.width / w);
    const top = Math.round((bounds[1] - y) * this.height / h);
    if (left < 0 || top < 0 || left + width > this.width || top + height > this.height) {
      throw new Error('表情图集裁剪超出原始画布');
    }
    return [left, top, width, height];
  }, width, height};
}

function validBounds(bounds) {
  return Array.isArray(bounds) && bounds.length === 4 && bounds.every(Number.isFinite) && bounds[2] > 0 && bounds[3] > 0;
}

function validSize(width, height) {
  return Number.isInteger(width) && width > 0 && width <= 4096 && Number.isInteger(height) && height > 0 && height <= 4096;
}

function collectFrames(manifest) {
  const {face, closure, drop} = manifest.axes;
  const tracks = manifest.tracks;
  const unique = new Map();
  for (const track of ['face', 'eyes']) {
    const frames = tracks[track].frames;
    const plane = face.length * closure.length;
    if (frames.length !== (track === 'face' ? face.length : drop.length * plane)) throw new Error('表情图集帧数无效');
    for (const [i, frame] of frames.entries()) {
      const {page, rect, bounds} = frame;
      const target = manifest.pages[page];
      if (!target || !validBounds(bounds) || !Array.isArray(rect) || rect.length !== 4 || !rect.every(Number.isInteger) ||
          rect[0] < 0 || rect[1] < 0 || !validSize(rect[2], rect[3]) ||
          rect[0] + rect[2] > target.width || rect[1] + rect[3] > target.height) throw new Error('表情图集帧区域无效');
      const key = `${page}:${rect}`;
      if (unique.has(key)) continue;
      const f = face[i % face.length];
      const c = track === 'face' ? 0 : closure[Math.floor(i / face.length) % closure.length];
      const d = track === 'face' ? 0 : drop[Math.floor(i / plane)];
      unique.set(key, {track, frame, pose: poseInputs(f, c, d)});
    }
  }
  return [...unique.values()];
}

async function drawSVG(source, serializer, ctx, [x, y, w, h], bounds, signal) {
  throwIfAborted(signal);
  const crop = source.crop(bounds, w, h);
  const url = URL.createObjectURL(new Blob([serializer.serializeToString(source.svg)], {type: 'image/svg+xml'}));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    throwIfAborted(signal);
    ctx.drawImage(image, ...crop, x, y, w, h);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * 首次启动时将作者态五官栅格化为固定图集。输入须是原始 SVG 部件，
 * 未绑定过实时表情或网格变形。克隆在首次 await 前完成，不修改舞台。
 */
export async function generateGPUExpression(parts, manifest, {onProgress, signal, prebuiltImages = null} = {}) {
  throwIfAborted(signal);
  if (manifest?.version !== 1 || !Array.isArray(manifest.pages) ||
      !manifest.pages.every(({width, height}) => validSize(width, height))) throw new Error('表情图集清单无效');
  const {scale: atlasScale, partScale, padding} = manifest;
  if (!Number.isFinite(atlasScale) || atlasScale <= 0 || !Number.isFinite(partScale) || partScale <= 0 ||
      !Number.isSafeInteger(padding) || padding < 2) {
    throw new Error('表情图集清单缺少有效的 scale / partScale / padding');
  }
  const hasPrebuilt = prebuiltImages !== null && prebuiltImages !== undefined;
  if (hasPrebuilt && (!Array.isArray(prebuiltImages) || prebuiltImages.length !== manifest.pages.length ||
      prebuiltImages.some((image, i) => !image || image.width !== manifest.pages[i].width ||
        image.height !== manifest.pages[i].height))) {
    throw new Error('预烘焙表情图集参数无效');
  }
  const byId = new Map(parts.map(part => [part.id, part]));
  const originals = IDS.map(id => {
    const part = byId.get(id);
    if (!part?.group || !part.defs) throw new Error(`缺少原始表情部件 ${id}`);
    return part;
  });
  const source = hasPrebuilt ? null : {
    face: makeSource(originals.slice(0, FACE_IDS.length), atlasScale),
    eyes: makeSource(originals.slice(FACE_IDS.length), atlasScale),
  };
  const baselines = originals.map(part => {
    const entry = manifest.parts[part.id];
    const {x, y, w, h} = entry?.bounds ?? {};
    const bounds = [x, y, w, h];
    if (!entry || !validSize(entry.width, entry.height) || !validBounds(bounds)) throw new Error(`表情底图参数无效 ${part.id}`);
    return {id: part.id, entry, bounds, source: makeSource([part], partScale)};
  });
  // The Android fast path already ships the four atlas pages. Only the five
  // full-resolution single-part textures are rendered here, skipping hundreds
  // of per-frame SVG decodes.
  const frames = hasPrebuilt ? [] : collectFrames(manifest);
  const serializer = new XMLSerializer();
  // Owned generated canvases only; prebuilt atlas pages belong to the caller and
  // are cleared by the asset loader if this function throws.
  const images = [];
  const partTextures = new Map();
  const total = baselines.length + frames.length;
  let done = 0;
  let binding;
  let success = false;
  let atlasImages = null;
  const label = '生成表情纹理';
  const progress = () => onProgress?.(done, total, label);
  try {
    progress();
    await new Promise(resolve => setTimeout(resolve, 0));
    throwIfAborted(signal);
    for (const {id, entry, bounds, source} of baselines) {
      const {width, height} = entry;
      const {image, ctx} = makeSurface(width, height);
      images.push(image);
      await drawSVG(source, serializer, ctx, [0, 0, width, height], bounds, signal);
      partTextures.set(id, {image, bounds: entry.bounds, width, height, padding});
      done++;
      progress();
    }
    if (hasPrebuilt) {
      atlasImages = prebuiltImages.slice();
    } else {
      const pages = manifest.pages.map(({width, height}) => {
        const surface = makeSurface(width, height);
        images.push(surface.image);
        return surface;
      });
      binding = bindExpression([...source.face.items, ...source.eyes.items]);
      for (const {track, frame: {page, rect, bounds}, pose} of frames) {
        throwIfAborted(signal);
        binding.update(pose);
        await drawSVG(source[track], serializer, pages[page].ctx, rect, bounds, signal);
        done++;
        progress();
        if (done % BATCH === 0 && done < total) await new Promise(resolve => setTimeout(resolve, 0));
      }
      atlasImages = pages.map(({image}) => image);
    }
    throwIfAborted(signal);
    success = true;
    return {images: atlasImages, partTextures};
  } finally {
    binding?.destroy();
    if (!success) for (const image of images) image.width = image.height = 0;
  }
}
