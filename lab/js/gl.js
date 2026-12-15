/**
 * gl.js —— WebGL2 网格变形渲染器
 *
 * 为什么要有它：
 *  - Canvas 2D 版是「逐三角形 clip + drawImage」。相邻三角形只能靠外扩来盖住
 *    抗锯齿细缝，但外扩会重复合成半透明像素，所以一碰就会看到斜向的三角网格。
 *    这是 Canvas 2D 逐三角形绘制的固有毛病，grow 调大调小都只能缓解。
 *  - WebGL 把整个部件作为一张纹理提交三角形网格：共享边只光栅化一次，
 *    没有缝、没有重复合成，细网格再密也不会出现网格线。
 *
 * 顶点格式：[x, y, u, v]（世界坐标 + 贴图 UV）。
 * 每个部件一个 VAO：静态 UV / 索引只建一次，每帧只更新位置。
 * 没有任何 WebGL2 时返回 null，由 main.js 原地退回 Canvas 2D。
 *
 * 注意：当前无头环境的 WebGL 需要 `tools/check-headless-gl.cjs` 里的
 * SwiftShader 兼容启动器（Android PRoot 下 memfd JIT 映射会被拒）；
 * 真机上直接用浏览器自己的 WebGL 即可。
 */

const VS = `#version 300 es
layout(location = 0) in vec2 aPos;
layout(location = 1) in vec2 aUv;
uniform vec2 uView;    // drawing buffer 尺寸（设备像素）
uniform float uScale;  // 摄像机：像素 / 世界单位
uniform vec2 uOffset;  // 摄像机平移（设备像素）
uniform vec3 uBreath;  // 呼吸：pivot.x, pivot.y, scale
uniform vec2 uSquash;  // 眼睛开合：centerY, scaleY（1 = 不压扁）
out vec2 vUv;
void main() {
  vec2 p = aPos;
  // 只给睁眼用的纵向压扁（眨眼 / 闭眼过渡）。
  p.y = uSquash.x + (p.y - uSquash.x) * uSquash.y;
  p = uBreath.xy + (p - uBreath.xy) * uBreath.z;
  vec2 px = p * uScale + uOffset;
  vec2 ndc = vec2(px.x / uView.x * 2.0 - 1.0, 1.0 - px.y / uView.y * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  vUv = aUv;
}`;

const FS = `#version 300 es
precision mediump float;
uniform sampler2D uTex;
uniform float uAlpha;
in vec2 vUv;
out vec4 outColor;
void main() {
  // 纹理上传时已经预乘 alpha；整件淡入淡出乘 uAlpha 即可。
  outColor = texture(uTex, vUv) * uAlpha;
}`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('shader compile failed: ' + log);
  }
  return sh;
}

// 透明衬边在缩小后仍给 mipmap 和各向异性采样留出空间。
const TEXTURE_PAD = 16;

/**
 * @param {HTMLCanvasElement} canvas
 * @returns {null | object}
 */
export function createGLRenderer(canvas) {
  let gl = null;
  try {
    gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    });
  } catch {
    gl = null;
  }
  if (!gl) return null;

  let program = null;
  try {
    const vs = compile(gl, gl.VERTEX_SHADER, VS);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FS);
    program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error('program link failed: ' + gl.getProgramInfoLog(program));
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
  } catch (err) {
    console.warn('[gl] WebGL2 初始化失败，退回 Canvas 2D：', err);
    return null;
  }
  gl.useProgram(program);

  const loc = {
    uView: gl.getUniformLocation(program, 'uView'),
    uScale: gl.getUniformLocation(program, 'uScale'),
    uOffset: gl.getUniformLocation(program, 'uOffset'),
    uBreath: gl.getUniformLocation(program, 'uBreath'),
    uSquash: gl.getUniformLocation(program, 'uSquash'),
    uAlpha: gl.getUniformLocation(program, 'uAlpha'),
    uTex: gl.getUniformLocation(program, 'uTex'),
  };

  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  const maxAniso = aniso ? Math.min(4, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 0;

  /** 部件图像 canvas → WebGL 纹理（按 canvas 对象缓存） */
  let texByCanvas = new WeakMap();
  /** mesh → 顶点/索引缓冲 */
  let meshByObject = new WeakMap();
  const textures = new Set();
  const buffers = new Set();
  const vaos = new Set();

  // 一个空 VAO 供静态部件或「当前没在形变」的部件使用。
  let quadVao = gl.createVertexArray();
  vaos.add(quadVao);
  let quadVbo = gl.createBuffer();
  buffers.add(quadVbo);
  let quadIbo = gl.createBuffer();
  buffers.add(quadIbo);
  const quadData = new Float32Array(16);
  gl.bindVertexArray(quadVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
  gl.bufferData(gl.ARRAY_BUFFER, quadData, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIbo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 1, 3, 2]), gl.STATIC_DRAW);
  gl.bindVertexArray(null);

  function getTexture(canvasImage) {
    let tex = texByCanvas.get(canvasImage);
    if (tex) return tex;
    tex = gl.createTexture();
    textures.add(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const padded = document.createElement('canvas');
    padded.width = canvasImage.width + TEXTURE_PAD * 2;
    padded.height = canvasImage.height + TEXTURE_PAD * 2;
    // 原图逐像素放回原位，网格向外的采样落在透明像素上。
    padded.getContext('2d').drawImage(canvasImage, TEXTURE_PAD, TEXTURE_PAD);
    // 上传时预乘 alpha，配合 ONE / ONE_MINUS_SRC_ALPHA 混合。
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, padded);
    // 1.5x 超采样贴图在手机上会被缩小，用 mipmap 避免毛发线条闪烁；
    // WebGL2 支持非 2 次幂纹理的 mipmap。
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (aniso && maxAniso > 0) {
      gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
    }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    texByCanvas.set(canvasImage, tex);
    return tex;
  }

  /** 为一个 SoftMesh 建立 GPU 数据（UV、索引、VAO） */
  function getMeshData(mesh, part) {
    let md = meshByObject.get(mesh);
    if (md) return md;
    const {cols, rows, parts} = mesh;
    const n = parts.length;
    const img = part.canvas;
    const pr = part.pr || 1;
    const texW = img.width + TEXTURE_PAD * 2;
    const texH = img.height + TEXTURE_PAD * 2;

    const uv = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const p = parts[i];
      uv[i * 2] = ((p.ox - part.offset.x) * pr + TEXTURE_PAD) / texW;
      uv[i * 2 + 1] = ((p.oy - part.offset.y) * pr + TEXTURE_PAD) / texH;
    }
    const data = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      data[i * 4 + 2] = uv[i * 2];
      data[i * 4 + 3] = uv[i * 2 + 1];
    }

    const idx = (c, r) => r * (cols + 1) + c;
    const indexCount = rows * cols * 6;
    const use32 = n > 65535;
    const indices = use32 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
    let k = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i00 = idx(c, r);
        const i10 = idx(c + 1, r);
        const i01 = idx(c, r + 1);
        const i11 = idx(c + 1, r + 1);
        indices[k++] = i00;
        indices[k++] = i10;
        indices[k++] = i01;
        indices[k++] = i10;
        indices[k++] = i11;
        indices[k++] = i01;
      }
    }

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    const ibo = gl.createBuffer();
    vaos.add(vao);
    buffers.add(vbo);
    buffers.add(ibo);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);

    md = {
      vao,
      vbo,
      data,
      uv,
      count: indexCount,
      indexType: use32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
    };
    meshByObject.set(mesh, md);
    return md;
  }

  function drawMesh(item) {
    const md = getMeshData(item.mesh, item.part);
    const parts = item.mesh.parts;
    const n = parts.length;
    const data = md.data;
    for (let i = 0; i < n; i++) {
      const p = parts[i];
      data[i * 4] = p.x;
      data[i * 4 + 1] = p.y;
    }
    gl.bindVertexArray(md.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, md.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    gl.drawElements(gl.TRIANGLES, md.count, md.indexType, 0);
  }

  function drawQuad(item) {
    const img = item.part.canvas;
    const o = item.part.offset;
    const pr = item.part.pr || 1;
    const x = o.x - TEXTURE_PAD / pr;
    const y = o.y - TEXTURE_PAD / pr;
    const w = (img.width + TEXTURE_PAD * 2) / pr;
    const h = (img.height + TEXTURE_PAD * 2) / pr;
    const d = quadData;
    d[0] = x; d[1] = y; d[2] = 0; d[3] = 0;
    d[4] = x + w; d[5] = y; d[6] = 1; d[7] = 0;
    d[8] = x; d[9] = y + h; d[10] = 0; d[11] = 1;
    d[12] = x + w; d[13] = y + h; d[14] = 1; d[15] = 1;
    gl.bindVertexArray(quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, d);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
  }

  const NO_SQUASH = Object.freeze({y: 0, s: 1});
  let disposed = false;

  function maxDisp(mesh) {
    let mx = 0;
    let my = 0;
    for (const p of mesh.parts) {
      const dx = Math.abs(p.x - p.ox);
      const dy = Math.abs(p.y - p.oy);
      if (dx > mx) mx = dx;
      if (dy > my) my = dy;
    }
    return Math.max(mx, my);
  }

  return {
    type: 'webgl2',
    /**
     * @param {object} opt
     * @param {Array} opt.items 已经按可见性/only 过滤好的部件
     * @param {object} opt.cam {s,tx,ty,cw,ch}
     * @param {number} opt.breathScale
     * @param {{x:number,y:number}} opt.breathPivot
     * @param {boolean} opt.forceStatic 调试：全部用静止位姿绘制
     * @param {Object<string, number>} [opt.alpha] 每个部件的不透明度
     * @param {Object<string, {y:number,s:number}>} [opt.squash] 每个部件的纵向压扁
     */
    render({
      items, cam, breathScale, breathPivot, forceStatic = false,
      alpha = null, squash = null,
    }) {
      if (disposed || gl.isContextLost()) return;
      const viewW = gl.drawingBufferWidth;
      const viewH = gl.drawingBufferHeight;
      gl.viewport(0, 0, viewW, viewH);
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      gl.useProgram(program);
      gl.uniform2f(loc.uView, viewW, viewH);
      gl.uniform1f(loc.uScale, cam.s);
      gl.uniform2f(loc.uOffset, cam.tx, cam.ty);
      gl.uniform3f(loc.uBreath, breathPivot.x, breathPivot.y, breathScale);
      gl.uniform1i(loc.uTex, 0);
      gl.activeTexture(gl.TEXTURE0);

      for (const it of items) {
        const a = alpha ? (alpha[it.id] ?? 1) : 1;
        if (a <= 0.003) continue;
        const sq = (squash && squash[it.id]) || NO_SQUASH;
        gl.uniform1f(loc.uAlpha, a);
        gl.uniform2f(loc.uSquash, sq.y, sq.s);
        gl.bindTexture(gl.TEXTURE_2D, getTexture(it.part.canvas));
        if (it.mesh && !forceStatic && maxDisp(it.mesh) >= 0.35) {
          drawMesh(it);
        } else {
          drawQuad(it);
        }
      }
      gl.bindVertexArray(null);
    },
    /** 只在 bench 这类需要真实 GPU 用时的探针里调用 */
    finish() {
      if (!disposed && !gl.isContextLost()) gl.finish();
    },
    /** 场景重建（换网格精度）时释放旧的 GPU 资源，避免泄漏 */
    clear() {
      for (const t of textures) gl.deleteTexture(t);
      for (const b of buffers) gl.deleteBuffer(b);
      for (const v of vaos) gl.deleteVertexArray(v);
      textures.clear();
      buffers.clear();
      vaos.clear();
      texByCanvas = new WeakMap();
      meshByObject = new WeakMap();
      // 重新建静态 quad
      const newVao = gl.createVertexArray();
      vaos.add(newVao);
      const newVbo = gl.createBuffer();
      buffers.add(newVbo);
      const newIbo = gl.createBuffer();
      buffers.add(newIbo);
      gl.bindVertexArray(newVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, newVbo);
      gl.bufferData(gl.ARRAY_BUFFER, quadData, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, newIbo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 1, 3, 2]), gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      quadVao = newVao;
      quadVbo = newVbo;
      quadIbo = newIbo;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const t of textures) gl.deleteTexture(t);
      for (const b of buffers) gl.deleteBuffer(b);
      for (const v of vaos) gl.deleteVertexArray(v);
      gl.deleteProgram(program);
    },
  };
}
