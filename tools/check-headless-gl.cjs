// Android PRoot / Ubuntu arm64. From the repository root:
//   node tools/check-headless-gl.cjs [output-directory]
// Reuse: const { launchChromium } = require('./tools/check-headless-gl.cjs');
//        const browser = await launchChromium(); // close with browser.close()
// Requires gcc, glibc headers, and the bundled Playwright + Chromium below.
// For trusted local pages only. The shim applies only to the browser process tree.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const root = '/opt/dsha-headless-153-pw163';
process.env.PLAYWRIGHT_BROWSERS_PATH = `${root}/browsers`;
const { chromium } = require(`${root}/node_modules/playwright`);

async function launchChromium() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpet-swiftshader-'));
  const lib = path.join(dir, 'swiftshader-proot.so');
  const cleanup = () => {
    if (fs.existsSync(lib)) fs.unlinkSync(lib);
    fs.rmdirSync(dir);
  };
  try {
    execFileSync('gcc', ['-O2', '-Wall', '-shared', '-fPIC', '-o', lib,
      path.join(__dirname, 'swiftshader-proot.c')]);
    const browser = await chromium.launch({
      channel: 'chromium', headless: true,
      args: ['--enable-unsafe-swiftshader'],
      env: { ...process.env, FONTCONFIG_FILE: `${root}/fonts.conf`,
        LD_PRELOAD: [lib, process.env.LD_PRELOAD].filter(Boolean).join(':') },
    });
    browser.once('disconnected', cleanup);
    return browser;
  } catch (error) {
    cleanup();
    throw error;
  }
}
module.exports = { launchChromium };

async function check(browser, type, output) {
  const { PNG } = require(`${root}/node_modules/playwright-core/lib/utilsBundle.js`);
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.setContent('<body style="margin:0"><canvas width="1280" height="900"></canvas>');
  const result = await page.evaluate(async type => {
    const canvas = document.querySelector('canvas');
    let lost = false;
    canvas.addEventListener('webglcontextlost', () => { lost = true; });
    const gl = canvas.getContext(type);
    if (!gl) throw Error(`Cannot create ${type}`);
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    const v2 = type === 'webgl2';
    const program = gl.createProgram();
    function shader(stage, code) {
      const s = gl.createShader(stage);
      gl.shaderSource(s, (v2 ? '#version 300 es\n' : '') + code);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
      gl.attachShader(program, s);
    }
    shader(gl.VERTEX_SHADER, `${v2 ? 'in' : 'attribute'} vec2 p;
      void main(){gl_Position=vec4(p,0.,1.);}`);
    shader(gl.FRAGMENT_SHADER, `precision mediump float; uniform float green;
      ${v2 ? 'out vec4 color;' : ''}
      void main(){${v2 ? 'color' : 'gl_FragColor'}=vec4(1.,green,0.8,1.);}`);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const green = gl.getUniformLocation(program, 'green');
    const pos = gl.getAttribLocation(program, 'p');
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-.7,-.7,.7,-.7,0,.7]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(pos);
    gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
    window.checkGL = () => {
      const err = gl.getError();
      if (lost || gl.isContextLost() || err) throw Error(`${type} lost=${lost || gl.isContextLost()} err=${err}`);
      return { lost: false, err };
    };
    const px = new Uint8Array(4);
    let frames = 0, start, elapsed;
    do {
      await new Promise(requestAnimationFrame);
      start ??= performance.now();
      const g = frames % 2 ? 128 : 64;
      gl.clearColor(0.2, 0.3, 0.4, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(green, g / 255);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(640, 450, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      window.checkGL();
      if ([255,g,204,255].some((v,i) => Math.abs(v-px[i]) > 1)) throw Error(`Frame ${frames}: ${px}`);
      frames++;
      elapsed = performance.now() - start;
    } while (frames < 60 || elapsed < 10000);
    return { renderer, frames, elapsedMs: Math.floor(elapsed), readPixels: [...px] };
  }, type);
  const file = path.join(output, `${type}.png`);
  const png = PNG.sync.read(await page.screenshot({ path: file }));
  const sample = (x,y) => [...png.data.subarray((y*png.width+x)*4, (y*png.width+x)*4+4)];
  const center = sample(640,450), corner = sample(10,10);
  const state = await page.evaluate(() => window.checkGL());
  if (result.readPixels.some((v,i) => Math.abs(center[i]-v)>2) ||
      [51,77,102,255].some((v,i) => Math.abs(corner[i]-v)>2)) {
    throw Error(`Unexpected screenshot ${file}: center ${center}, corner ${corner}`);
  }
  console.log(type, { ...result, ...state, center, corner, file });
  await page.close();
}

async function main() {
  const output = process.argv[2] ? path.resolve(process.argv[2]) : fs.mkdtempSync(path.join(os.tmpdir(), 'mpet-gl-'));
  fs.mkdirSync(output, { recursive: true });
  const browser = await launchChromium();
  const timeout = setTimeout(() => { console.error('WebGL check timed out'); process.exitCode = 1; browser.close(); }, 90000);
  try {
    console.log('Chromium', browser.version());
    for (const type of ['webgl2', 'webgl']) await check(browser, type, output);
  } finally {
    clearTimeout(timeout);
    await browser.close();
  }
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
