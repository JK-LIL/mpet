/** Recreate static GPU textures from pristine SVG, using the offline export's pixel grid. */
const SVG_NS = 'http://www.w3.org/2000/svg';

export function validateTexture(entry, padding, id) {
  const {bounds, width, height} = entry ?? {};
  if (!bounds || !['x', 'y', 'w', 'h'].every(key => Number.isFinite(bounds[key])) || bounds.w <= 0 || bounds.h <= 0 ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 ||
      !Number.isSafeInteger(padding) || padding < 2 || width <= padding * 2 || height <= padding * 2) {
    throw new Error(`部件 ${id} 的纹理条目无效`);
  }
}

/** Nearest integer if within floating-point epsilon, else null. */
function nearInteger(value) {
  if (!Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return Math.abs(value - rounded) < 1e-7 ? rounded : null;
}

/** Read fresh artwork instead of cloning an SVG group that the live renderer mutates. */
export async function generateStaticTexture(svgText, entry, {viewBox, scale, padding, id, signal}) {
  validateTexture(entry, padding, id);
  signal?.throwIfAborted();
  if (!Number.isFinite(scale) || scale <= 0) throw new Error(`部件 ${id} 的纹理倍率无效`);
  const imageSVG = new DOMParser().parseFromString(svgText, 'image/svg+xml').documentElement;
  if (imageSVG.localName !== 'svg' || imageSVG.namespaceURI !== SVG_NS) throw new Error(`部件 ${id} 的纹理源 SVG 无效`);
  const [x, y, worldWidth, worldHeight] = viewBox;
  // 1.5× 等半像素倍率会把整数世界坐标变成 IEEE-754 的 123.49999999999999；
  // 仅接受最近整数（<1e-7）的偏差并把源坐标取整，bounds/UV 契约保持不变。
  const fullWidth = nearInteger(worldWidth * scale);
  const fullHeight = nearInteger(worldHeight * scale);
  const {bounds, width, height} = entry;
  const sx = nearInteger((bounds.x - x) * scale);
  const sy = nearInteger((bounds.y - y) * scale);
  const pixelWidth = nearInteger(bounds.w * scale);
  const pixelHeight = nearInteger(bounds.h * scale);
  if (fullWidth === null || fullHeight === null || sx === null || sy === null ||
      pixelWidth === null || pixelHeight === null || !(fullWidth > 0) || !(fullHeight > 0) ||
      width !== pixelWidth || height !== pixelHeight) {
    throw new Error(`部件 ${id} 的纹理与原 SVG 像素网格不一致`);
  }
  // Match the reference export: rasterize the whole viewport first so filters and
  // clipped geometry resolve on the same sampling grid, then copy content pixels.
  imageSVG.setAttribute('width', fullWidth);
  imageSVG.setAttribute('height', fullHeight);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(imageSVG)], {type: 'image/svg+xml'}));
  const source = new Image();
  try {
    source.src = url;
    await source.decode();
    signal?.throwIfAborted();
    const image = Object.assign(document.createElement('canvas'), {width, height});
    const context = image.getContext('2d');
    if (!context) throw new Error('无法创建纹理画布');
    const scratch = Object.assign(document.createElement('canvas'), {width: fullWidth, height: fullHeight});
    try {
      const raster = scratch.getContext('2d', {willReadFrequently: true});
      if (!raster) throw new Error('无法创建 SVG 栅格画布');
      raster.drawImage(source, 0, 0);
      const w = width - padding * 2;
      const h = height - padding * 2;
      context.drawImage(scratch, sx + padding, sy + padding, w, h, padding, padding, w, h);
    } finally {
      scratch.width = scratch.height = 0;
    }
    return {image, bounds, width, height, padding};
  } catch (error) {
    signal?.throwIfAborted();
    throw new Error(`无法生成部件 ${id} 的纹理：${error.message}`, {cause: error});
  } finally {
    source.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}
