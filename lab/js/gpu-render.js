/** WebGL2 draws one textured mesh per part in the SVG manifest's paint order. */
const SVG_NS = 'http://www.w3.org/2000/svg';
const PAD = 8;
const MAX_FRAMES = 4;
const IDENTITY = [1, 0, 0, 1, 0, 0];
const NO_SQUASH = {y: 0, s: 1};
const FACE_PARTS = new Set(['face', 'face-pout', 'eyes-open', 'eyes-pout', 'eyes-closed']);
const QUAD_INDICES = new Uint16Array([0, 1, 2, 1, 3, 2]);

const VERTEX = `#version 300 es
layout(location=0) in vec2 aPosition;
layout(location=1) in vec2 aRest;
uniform vec2 uView;
uniform vec2 uOffset;
uniform float uScale;
uniform vec3 uBreath;
uniform vec2 uSquash;
uniform vec4 uAffine;
uniform vec2 uTranslate;
out vec2 vRest;
void main() {
  vec2 p = mat2(uAffine) * aPosition + uTranslate;
  p.y = uSquash.x + (p.y - uSquash.x) * uSquash.y;
  p = uBreath.xy + (p - uBreath.xy) * uBreath.z;
  vec2 clip = (p * uScale + uOffset) / uView;
  gl_Position = vec4(2.0 * clip.x - 1.0, 1.0 - 2.0 * clip.y, 0.0, 1.0);
  vRest = aRest;
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vRest;
out vec4 color;
uniform int uFrames;
uniform vec4 uBounds[4];
uniform vec4 uRect[4];
uniform vec4 uWeights;
uniform sampler2D uTexture0;
uniform sampler2D uTexture1;
uniform sampler2D uTexture2;
uniform sampler2D uTexture3;
vec2 frameUV(vec2 t, vec4 rect) {
  return rect.xy + clamp(t, 0.0, 1.0) * rect.zw;
}
vec4 sampleFrame(sampler2D tex, vec4 bounds, vec4 rect) {
  vec2 t = (vRest - bounds.xy) * bounds.zw;
  vec4 rgba = texture(tex, frameUV(t, rect));
  return all(greaterThanEqual(t, vec2(0.0))) && all(lessThanEqual(t, vec2(1.0))) ? rgba : vec4(0.0);
}
void main() {
  color = sampleFrame(uTexture0, uBounds[0], uRect[0]) * uWeights.x;
  if (uFrames > 1) color += sampleFrame(uTexture1, uBounds[1], uRect[1]) * uWeights.y;
  if (uFrames > 2) color += sampleFrame(uTexture2, uBounds[2], uRect[2]) * uWeights.z;
  if (uFrames > 3) color += sampleFrame(uTexture3, uBounds[3], uRect[3]) * uWeights.w;
}`;

function checkGLError(gl, label) {
  const errors = [];
  let error;
  while ((error = gl.getError()) !== gl.NO_ERROR) errors.push(`0x${error.toString(16)}`);
  if (errors.length) throw new Error(`${label}失败 (${errors.join(', ')})`);
}

function requireGLResource(gl, resource, label) {
  if (resource !== null) return resource;
  checkGLError(gl, label);
  throw new Error(`${label}失败`);
}

function makeProgram(gl) {
  const program = requireGLResource(gl, gl.createProgram(), '创建 GPU 程序');
  const shaders = [];
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = requireGLResource(gl, gl.createShader(type), '创建 GPU 着色器');
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      checkGLError(gl, '编译 GPU 着色器');
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    checkGLError(gl, '链接 GPU 程序');
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    return program;
  } catch (error) {
    gl.deleteProgram(program);
    throw error;
  } finally {
    for (const shader of shaders) gl.deleteShader(shader);
  }
}

function rectangle(value) {
  const [x, y, w, h] = Array.isArray(value) ? value : [value?.x, value?.y, value?.w, value?.h];
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) throw new Error('GPU 贴图矩形无效');
  return {x, y, w, h};
}

function decodeImage(src) {
  const image = new Image();
  image.src = src;
  return image.decode().then(() => image);
}

async function resolveImage(source) {
  if (typeof source === 'string') return decodeImage(source);
  if (source?.decode && !source.naturalWidth) await source.decode();
  return source;
}

function imageSize(image) {
  const w = image?.naturalWidth ?? image?.width;
  const h = image?.naturalHeight ?? image?.height;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1) throw new Error('GPU 贴图尚未解码');
  return {w, h};
}

async function rasterizePart(part, scale) {
  const sourceBounds = rectangle(part.bounds);
  const w = Math.ceil(sourceBounds.w * scale) + PAD * 2;
  const h = Math.ceil(sourceBounds.h * scale) + PAD * 2;
  const bounds = {x: sourceBounds.x - PAD / scale, y: sourceBounds.y - PAD / scale, w: w / scale, h: h / scale};
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', w);
  svg.setAttribute('height', h);
  svg.setAttribute('viewBox', `${bounds.x} ${bounds.y} ${bounds.w} ${bounds.h}`);
  const group = part.group.cloneNode(true);
  group.removeAttribute('display');
  group.removeAttribute('transform');
  group.style.removeProperty('opacity');
  svg.append(part.defs.cloneNode(true), group);
  const blobUrl = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], {type: 'image/svg+xml'}));
  try {
    const image = await decodeImage(blobUrl);
    // Retain raster pixels so context restoration never reruns SVG rasterization.
    const raster = document.createElement('canvas');
    raster.width = w;
    raster.height = h;
    raster.getContext('2d').drawImage(image, 0, 0);
    return {image: raster, bounds, padding: PAD};
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

function meshIndices(mesh) {
  const {cols, rows, parts} = mesh;
  const Indices = parts.length > 65536 ? Uint32Array : Uint16Array;
  const indices = new Indices(cols * rows * 6);
  const stride = cols + 1;
  let offset = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const i = row * stride + col;
      indices.set([i, i + 1, i + stride, i + 1, i + stride + 1, i + stride], offset);
      offset += 6;
    }
  }
  return indices;
}

function quadVertices({x, y, w, h}) {
  return new Float32Array([x, y, x + w, y, x, y + h, x + w, y + h]);
}

function gpuInfo(gl) {
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const unmaskedRenderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null;
  const renderer = gl.getParameter(gl.RENDERER);
  const softwareHint = (unmaskedRenderer ?? renderer)?.match(/SwiftShader|llvmpipe|softpipe|software rasterizer/i)?.[0] ?? null;
  return {
    vendor: gl.getParameter(gl.VENDOR), renderer, unmaskedRenderer, softwareHint,
    hardwareStatus: softwareHint ? 'software-hint' : 'unknown',
    version: gl.getParameter(gl.VERSION),
    shadingLanguageVersion: gl.getParameter(gl.SHADING_LANGUAGE_VERSION),
    unmaskedVendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : null,
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
  };
}

/** WebGL2 is optional. The caller owns the canvas box, backing size and SVG fallback. */
export function createGPURenderer(canvas) {
  let gl;
  try {
    gl = canvas.getContext('webgl2', {alpha: true, antialias: true, premultipliedAlpha: true,
      depth: false, stencil: false, preserveDrawingBuffer: false, powerPreference: 'high-performance'});
  } catch {
    return null;
  }
  if (!gl) return null;

  const diagnostics = {mode: 'webgl2', ready: false, contextLost: false, restoreCount: 0,
    error: null, svgFallbackParts: [], ...gpuInfo(gl)};
  const sourceImages = new Map();
  const partSources = new WeakMap();
  let program;
  let uniforms;
  let sharedQuad;
  let transparentTexture;
  let gpuImages = new Map();
  let entries = new Map();
  let loaded = null;
  let disposed = false;
  let serial = 0;
  const frameBounds = new Float32Array(4 * MAX_FRAMES);
  const frameRects = new Float32Array(4 * MAX_FRAMES);
  const frameWeights = new Float32Array(MAX_FRAMES);
  const framesBuffer = Array.from({length: MAX_FRAMES}, () => ({texture: null, bounds: null, rect: null}));
  const boundTextures = new Array(MAX_FRAMES);

  function notify() {
    api.onStatusChange?.(diagnostics);
  }

  function active() {
    return !disposed && !diagnostics.contextLost && !gl.isContextLost();
  }

  function createGeometry(rest, indices, dynamic) {
    const geometry = {};
    try {
      geometry.vao = requireGLResource(gl, gl.createVertexArray(), '创建 GPU 顶点数组');
      geometry.restBuffer = requireGLResource(gl, gl.createBuffer(), '创建 GPU 静止坐标缓冲');
      geometry.position = dynamic === true
        ? requireGLResource(gl, gl.createBuffer(), '创建 GPU 动态坐标缓冲')
        : geometry.restBuffer;
      geometry.index = requireGLResource(gl, gl.createBuffer(), '创建 GPU 索引缓冲');
      const {vao, restBuffer, position, index} = geometry;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, restBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, rest, dynamic === 'quad' ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(1);
      if (position !== restBuffer) {
        gl.bindBuffer(gl.ARRAY_BUFFER, position);
        gl.bufferData(gl.ARRAY_BUFFER, rest, gl.DYNAMIC_DRAW);
      }
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      checkGLError(gl, '上传 GPU 几何');
      return {...geometry, rest, data: dynamic === true ? rest.slice() : null,
        count: indices.length, type: indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT};
    } catch (error) {
      gl.bindVertexArray(null);
      deleteGeometry(geometry);
      throw error;
    }
  }

  function deleteGeometry(geometry) {
    if (!geometry) return;
    if (geometry.vao) gl.deleteVertexArray(geometry.vao);
    if (geometry.position && geometry.position !== geometry.restBuffer) gl.deleteBuffer(geometry.position);
    if (geometry.restBuffer) gl.deleteBuffer(geometry.restBuffer);
    if (geometry.index) gl.deleteBuffer(geometry.index);
  }

  function releaseInitialization() {
    deleteGeometry(sharedQuad);
    if (transparentTexture) gl.deleteTexture(transparentTexture);
    if (program) {
      gl.useProgram(null);
      gl.deleteProgram(program);
    }
    sharedQuad = null;
    transparentTexture = null;
    program = null;
    uniforms = null;
    boundTextures.fill(undefined);
  }

  function initialize() {
    if (program && uniforms && sharedQuad && transparentTexture) return;
    try {
      program = makeProgram(gl);
      const location = name => requireGLResource(gl, gl.getUniformLocation(program, name), `获取 GPU uniform ${name}`);
      uniforms = Object.fromEntries(['uView', 'uOffset', 'uScale', 'uBreath', 'uSquash', 'uAffine', 'uTranslate',
        'uFrames', 'uBounds', 'uRect', 'uWeights'].map(name => [name, location(name)]));
      gl.useProgram(program);
      for (let i = 0; i < MAX_FRAMES; i++) gl.uniform1i(location(`uTexture${i}`), i);
      checkGLError(gl, '初始化 GPU 程序');
      // Position and rest share one buffer for the affine expression quad.
      sharedQuad = createGeometry(new Float32Array(8), QUAD_INDICES, 'quad');
      transparentTexture = requireGLResource(gl, gl.createTexture(), '创建 GPU 透明纹理');
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, transparentTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      checkGLError(gl, '上传 GPU 透明纹理');
    } catch (error) {
      releaseInitialization();
      throw error;
    }
  }

  function textureFor(key, sources) {
    if (gpuImages.has(key)) return gpuImages.get(key);
    const {image, atlas} = sources.get(key);
    const {w, h} = imageSize(image);
    if (Math.max(w, h) > diagnostics.maxTextureSize) throw new Error(`GPU 贴图 ${w}×${h} 超过纹理上限 ${diagnostics.maxTextureSize}`);
    const label = `上传 GPU 贴图 ${w}×${h}`;
    const texture = requireGLResource(gl, gl.createTexture(), '创建 GPU 贴图');
    gl.activeTexture(gl.TEXTURE0);
    boundTextures[0] = undefined;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    try {
      // DOM top row corresponds to v=0. UNPACK premultiplies the PNG's straight alpha.
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      // An atlas cannot mipmap adjacent cells as one image without cross-cell bleed.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, atlas ? gl.LINEAR : gl.LINEAR_MIPMAP_LINEAR);
      if (!atlas) gl.generateMipmap(gl.TEXTURE_2D);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      checkGLError(gl, label);
    } catch (error) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.deleteTexture(texture);
      throw error;
    }
    const result = {texture, w, h};
    gpuImages.set(key, result);
    return result;
  }

  async function readSource(part, scale) {
    const cached = partSources.get(part);
    if (cached && cached.asset === part.gpu && (part.gpu || cached.scale === scale)) return cached.promise;
    const asset = part.gpu;
    const promise = (async () => {
      if (!asset?.image) return rasterizePart(part, scale);
      if (asset.rect || asset.padding >= 2) return asset;
      const image = await resolveImage(asset.image);
      const {w, h} = imageSize(image);
      const bounds = rectangle(asset.bounds ?? part.bounds);
      const dx = PAD * bounds.w / w;
      const dy = PAD * bounds.h / h;
      const padded = document.createElement('canvas');
      padded.width = w + 2 * PAD;
      padded.height = h + 2 * PAD;
      padded.getContext('2d').drawImage(image, PAD, PAD);
      return {image: padded, bounds: {x: bounds.x - dx, y: bounds.y - dy, w: bounds.w + 2 * dx, h: bounds.h + 2 * dy}, padding: PAD};
    })();
    const entry = {asset, scale, promise};
    partSources.set(part, entry);
    try {
      return await promise;
    } catch (error) {
      if (partSources.get(part) === entry) partSources.delete(part);
      throw error;
    }
  }

  function imageFor(source) {
    if (!sourceImages.has(source)) {
      const pending = resolveImage(source).then(image => {
        // ImageBitmap bypasses UNPACK_PREMULTIPLY_ALPHA_WEBGL. Normalize it to a DOM source.
        if (typeof ImageBitmap === 'undefined' || !(image instanceof ImageBitmap)) return image;
        const raster = document.createElement('canvas');
        raster.width = image.width;
        raster.height = image.height;
        raster.getContext('2d').drawImage(image, 0, 0);
        return raster;
      });
      sourceImages.set(source, pending);
      pending.catch(() => { if (sourceImages.get(source) === pending) sourceImages.delete(source); });
    }
    return sourceImages.get(source);
  }

  function setFrame(frame, asset) {
    const image = gpuImages.get(asset.image);
    const bounds = rectangle(asset.bounds);
    const rect = asset.rect ? rectangle(asset.rect) : {x: 0, y: 0, w: image.w, h: image.h};
    if (rect.x < 0 || rect.y < 0 || rect.x + rect.w > image.w || rect.y + rect.h > image.h) throw new Error('GPU 图集矩形超出贴图');
    frame.texture = image.texture;
    frame.bounds = bounds;
    frame.rect = {x: rect.x / image.w, y: rect.y / image.h, w: rect.w / image.w, h: rect.h / image.h};
    return frame;
  }

  function gpuMesh(mesh) {
    if (!mesh) return null;
    const rest = new Float32Array(mesh.parts.length * 2);
    for (let i = 0; i < mesh.parts.length; i++) {
      rest[i * 2] = mesh.parts[i].ox;
      rest[i * 2 + 1] = mesh.parts[i].oy;
    }
    return createGeometry(rest, meshIndices(mesh), true);
  }

  function upload(request) {
    const next = new Map();
    const created = [];
    const newTextures = [];
    try {
      for (const [key] of request.sources) {
        if (gpuImages.has(key)) continue;
        textureFor(key, request.sources);
        newTextures.push(key);
      }
      for (const [item, asset] of request.parts) {
        if (!asset) continue;
        const old = entries.get(item);
        if (old?.asset === asset) {
          next.set(item, old);
          continue;
        }
        const frame = setFrame({}, asset);
        const quad = createGeometry(quadVertices(frame.bounds), QUAD_INDICES, false);
        created.push(quad);
        const mesh = gpuMesh(item.mesh);
        created.push(mesh);
        next.set(item, {asset, frame, quad, mesh});
      }
    } catch (error) {
      for (const geometry of created) deleteGeometry(geometry);
      for (const key of newTextures) {
        gl.deleteTexture(gpuImages.get(key).texture);
        gpuImages.delete(key);
      }
      throw error;
    }
    for (const [item, old] of entries) {
      if (next.get(item) === old) continue;
      deleteGeometry(old.quad);
      deleteGeometry(old.mesh);
    }
    for (const [key, image] of gpuImages) {
      if (request.sources.has(key)) continue;
      gl.deleteTexture(image.texture);
      gpuImages.delete(key);
    }
    entries = next;
  }

  async function prepare(items, {textures = [], rasterScale = 2} = {}) {
    const stamp = ++serial;
    try {
      const sources = new Map();
      const addSource = async (asset, atlas) => {
        const key = asset.image;
        if (!sources.has(key)) sources.set(key, {image: null, atlas});
        const entry = sources.get(key);
        entry.atlas ||= atlas;
        entry.image = await imageFor(key);
      };
      const pages = textures.map(asset => addSource(asset, true));
      const parts = await Promise.all(items.map(async item => {
        // An atlas owns all five face layers when its selector is supplied by the caller.
        if (textures.length && FACE_PARTS.has(item.id) && !item.part.gpu) return [item, null];
        const asset = await readSource(item.part, rasterScale);
        await addSource(asset, Boolean(asset.rect));
        return [item, asset];
      }).concat(pages)).then(results => results.slice(0, items.length));
      if (disposed || stamp !== serial) return false;
      const request = {parts, sources};
      if (active()) {
        initialize();
        upload(request);
      }
      loaded = request;
      for (const key of sourceImages.keys()) if (!sources.has(key)) sourceImages.delete(key);
      diagnostics.ready = active();
      diagnostics.svgFallbackParts = parts.filter(([item, asset]) => asset && !item.part.gpu?.image).map(([item]) => item.id);
      diagnostics.error = null;
    } catch (error) {
      if (disposed || stamp !== serial) return false;
      diagnostics.error = error.message;
      diagnostics.ready = false;
      notify();
      throw error;
    }
    notify();
    return diagnostics.ready;
  }

  function bindFrameTexture(index, texture) {
    if (boundTextures[index] === texture) return;
    gl.activeTexture(gl.TEXTURE0 + index);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    boundTextures[index] = texture;
  }

  function registerFrame(index, frame, weight) {
    const {bounds, rect, texture} = frame;
    const offset = index * 4;
    frameBounds[offset] = bounds.x;
    frameBounds[offset + 1] = bounds.y;
    frameBounds[offset + 2] = 1 / bounds.w;
    frameBounds[offset + 3] = 1 / bounds.h;
    frameRects[offset] = rect.x;
    frameRects[offset + 1] = rect.y;
    frameRects[offset + 2] = rect.w;
    frameRects[offset + 3] = rect.h;
    frameWeights[index] = weight;
    bindFrameTexture(index, texture);
  }

  function draw(geometry, count, affine = IDENTITY, squash = NO_SQUASH) {
    gl.uniform4f(uniforms.uAffine, affine[0], affine[1], affine[2], affine[3]);
    gl.uniform2f(uniforms.uTranslate, affine[4], affine[5]);
    gl.uniform2f(uniforms.uSquash, squash.y, squash.s);
    gl.uniform1i(uniforms.uFrames, count);
    gl.uniform4fv(uniforms.uBounds, frameBounds.subarray(0, count * 4));
    gl.uniform4fv(uniforms.uRect, frameRects.subarray(0, count * 4));
    gl.uniform4fv(uniforms.uWeights, frameWeights);
    for (let i = count; i < MAX_FRAMES; i++) bindFrameTexture(i, transparentTexture);
    gl.bindVertexArray(geometry.vao);
    gl.drawElements(gl.TRIANGLES, geometry.count, geometry.type, 0);
  }

  function updateMesh(geometry, mesh) {
    const {data, rest} = geometry;
    let moved = false;
    let changed = false;
    for (let i = 0; i < mesh.parts.length; i++) {
      const {x, y} = mesh.parts[i];
      const offset = i * 2;
      const px = Math.fround(x), py = Math.fround(y);
      moved ||= Math.abs(px - rest[offset]) >= 0.05 || Math.abs(py - rest[offset + 1]) >= 0.05;
      changed ||= px !== data[offset] || py !== data[offset + 1];
    }
    if (moved && changed) {
      for (let i = 0; i < mesh.parts.length; i++) {
        data[i * 2] = mesh.parts[i].x;
        data[i * 2 + 1] = mesh.parts[i].y;
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, geometry.position);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    }
    return moved;
  }

  function drawExpression(selection) {
    let count = 0;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const {gpu, alpha = 1} of selection.frames) {
      if (alpha <= 0 || count === MAX_FRAMES || !gpuImages.has(gpu.image)) continue;
      const frame = setFrame(framesBuffer[count], gpu);
      const {x, y, w, h} = frame.bounds;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + w);
      bottom = Math.max(bottom, y + h);
      registerFrame(count++, frame, alpha);
    }
    if (!count) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, sharedQuad.position);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, quadVertices({x: left, y: top, w: right - left, h: bottom - top}));
    draw(sharedQuad, count, selection.affine, selection.squash);
  }

  function clear() {
    if (!active()) return;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  function render(args) {
    if (!active() || !diagnostics.ready) return false;
    const {items, cam, breathScale = 1, breathPivot, forceStatic = false, alpha, squash, only, expression} = args;
    const {drawingBufferWidth: w, drawingBufferHeight: h} = gl;
    if (!w || !h || !(cam.cw > 0) || !(cam.ch > 0)) return false;
    gl.viewport(0, 0, w, h);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    clear();
    gl.useProgram(program);
    gl.uniform2f(uniforms.uView, cam.cw, cam.ch);
    gl.uniform2f(uniforms.uOffset, cam.tx, cam.ty);
    gl.uniform1f(uniforms.uScale, cam.s);
    gl.uniform3f(uniforms.uBreath, breathPivot.x, breathPivot.y, breathScale);
    for (const item of items) {
      if (item.visible === false || (only && only !== item.id)) continue;
      const selection = FACE_PARTS.has(item.id) ? expression?.(item, args) : undefined;
      if (selection) {
        drawExpression(selection);
        continue;
      }
      const opacity = alpha?.[item.id] ?? 1;
      const entry = entries.get(item);
      if (!entry || opacity <= 0.003) continue;
      const {frame, mesh, quad} = entry;
      registerFrame(0, frame, opacity);
      draw(mesh && !forceStatic && updateMesh(mesh, item.mesh) ? mesh : quad, 1, IDENTITY, squash?.[item.id]);
    }
    gl.bindVertexArray(null);
    return true;
  }

  function onLost(event) {
    event.preventDefault();
    diagnostics.contextLost = true;
    diagnostics.ready = false;
    entries = new Map();
    gpuImages = new Map();
    program = null;
    uniforms = null;
    sharedQuad = null;
    transparentTexture = null;
    boundTextures.fill(undefined);
    notify();
  }

  function onRestored() {
    diagnostics.contextLost = false;
    diagnostics.ready = false;
    diagnostics.restoreCount++;
    try {
      Object.assign(diagnostics, gpuInfo(gl));
      initialize();
      if (loaded) upload(loaded);
      diagnostics.ready = !!loaded && active();
      diagnostics.error = null;
    } catch (error) {
      diagnostics.ready = false;
      diagnostics.error = error.message;
    }
    notify();
  }

  function destroy() {
    if (disposed) return;
    canvas.removeEventListener('webglcontextlost', onLost);
    canvas.removeEventListener('webglcontextrestored', onRestored);
    if (active()) {
      for (const {mesh, quad} of entries.values()) {
        deleteGeometry(mesh);
        deleteGeometry(quad);
      }
      for (const {texture} of gpuImages.values()) gl.deleteTexture(texture);
      releaseInitialization();
    }
    disposed = true;
    diagnostics.ready = false;
    entries.clear();
    gpuImages.clear();
    sourceImages.clear();
    loaded = null;
  }

  const api = {prepare, render, clear, finish() { if (active()) gl.finish(); }, diagnostics, destroy, onStatusChange: null};
  try {
    initialize();
  } catch (error) {
    console.warn('[GPU] WebGL2 初始化失败', error);
    destroy();
    return null;
  }
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  return api;
}
