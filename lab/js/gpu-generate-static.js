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

/** Read fresh artwork instead of cloning an SVG group that the live renderer mutates. */
export async function generateStaticTexture(svgText, entry, {viewBox, scale, padding, id, signal}) {
  validateTexture(entry, padding, id);
  signal?.throwIfAborted();
  const imageSVG = new DOMParser().parseFromString(svgText, 'image/svg+xml').documentElement;
  if (imageSVG.localName !== 'svg' || imageSVG.namespaceURI !== SVG_NS) throw new Error(`部件 ${id} 的纹理源 SVG 无效`);
  const [x, y, worldWidth, worldHeight] = viewBox;
  const fullWidth = worldWidth * scale;
  const fullHeight = worldHeight * scale;
  const {bounds, width, height} = entry;
  const sx = (bounds.x - x) * scale;
  const sy = (bounds.y - y) * scale;
  if (![fullWidth, fullHeight, sx, sy].every(Number.isSafeInteger) || !(fullWidth > 0) || !(fullHeight > 0) ||
      width !== bounds.w * scale || height !== bounds.h * scale) {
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
