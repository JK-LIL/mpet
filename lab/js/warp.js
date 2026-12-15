/**
 * warp.js —— 网格贴图变形渲染（Canvas 2D）
 *
 * 把一张位图按三角网格做仿射变形：
 *   每个网格格子拆成两个三角形，逐三角形 clip + 仿射变换 + drawImage。
 *
 * 为什么不用矢量：部件已经从 SVG 光栅化成位图，运行时统一走 canvas。
 * SVG 仍然是设计母版，改了母版重新导出部件即可。
 *
 * 一个三角形要做的事：
 *   1) 求「源三角形 → 目标三角形」的仿射矩阵
 *   2) 按目标三角形裁剪
 *   3) 施加仿射后把整张贴图画上去（裁剪保证只画到三角形内）
 */

/** 求 2x2 逆矩阵，返回 null 表示退化 */
function inv2(a, b, c, d) {
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-9) return null;
  const s = 1 / det;
  return [d * s, -b * s, -c * s, a * s];
}

/**
 * 把源图 `img` 的三个源点映射到三个目标点。
 * 源点坐标是相对 `img` 左上角的像素坐标。
 */
function drawTriangle(ctx, img, sx0, sy0, sx1, sy1, sx2, sy2, dx0, dy0, dx1, dy1, dx2, dy2, grow) {
  // 注意：外扩只用于裁剪路径，**不能**拿去算仿射矩阵。
  // 如果连着目标三角形一起外扩，源三角形会被放大 grow 倍，
  // 相邻三角形在接缝处的纹理对不上，就会出现一整格一整格的纹路。
  // 正确做法：映射仍是「源三角形 → 原目标三角形」，只把裁剪区域稍微放大，
  // 多覆盖的一条边由相邻纹理自然填上。
  const a = sx1 - sx0;
  const b = sx2 - sx0;
  const c = sy1 - sy0;
  const d = sy2 - sy0;
  const inv = inv2(a, b, c, d);
  if (!inv) return;

  const A = dx1 - dx0;
  const B = dx2 - dx0;
  const C = dy1 - dy0;
  const D = dy2 - dy0;

  // M = 目标基底 * 源基底^-1
  const m00 = A * inv[0] + B * inv[2];
  const m01 = A * inv[1] + B * inv[3];
  const m10 = C * inv[0] + D * inv[2];
  const m11 = C * inv[1] + D * inv[3];

  // t = d0 - M * s0
  const e = dx0 - (m00 * sx0 + m01 * sy0);
  const f = dy0 - (m10 * sx0 + m11 * sy0);

  // 裁剪路径：围绕重心稍微外扩，盖住相邻三角形之间的抗锯齿细缝
  const cx = (dx0 + dx1 + dx2) / 3;
  const cy = (dy0 + dy1 + dy2) / 3;
  const ex0 = cx + (dx0 - cx) * grow;
  const ey0 = cy + (dy0 - cy) * grow;
  const ex1 = cx + (dx1 - cx) * grow;
  const ey1 = cy + (dy1 - cy) * grow;
  const ex2 = cx + (dx2 - cx) * grow;
  const ey2 = cy + (dy2 - cy) * grow;

  ctx.save();
  ctx.beginPath();
  ctx.moveTo(ex0, ey0);
  ctx.lineTo(ex1, ey1);
  ctx.lineTo(ex2, ey2);
  ctx.closePath();
  ctx.clip();
  ctx.transform(m00, m10, m01, m11, e, f);
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

/**
 * 画一个部件。
 * @param {CanvasRenderingContext2D} ctx
 * @param {HTMLCanvasElement|ImageBitmap} img  部件的位图（已裁剪到 bounds）
 * @param {import('./physics.js').SoftMesh} mesh
 * @param {{x:number,y:number}} offset 位图左上角对应的世界坐标
 * @param {number} grow 三角形外扩系数
 * @param {boolean} wire 是否画网格线（调试）
 */
export function drawWarpedPart(ctx, img, mesh, offset, grow = 1.05, wire = false, pr = 1) {
  const {cols, rows, parts} = mesh;
  const idx = (c, r) => r * (cols + 1) + c;

  // 源坐标要换算到位图的**像素**坐标（部件是按 pr 倍超采样光栅化的）
  // pr 由调用方传入（部件位图相对世界坐标的倍率）
  const src = (i) => [(parts[i].ox - offset.x) * pr, (parts[i].oy - offset.y) * pr];

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i00 = idx(c, r);
      const i10 = idx(c + 1, r);
      const i01 = idx(c, r + 1);
      const i11 = idx(c + 1, r + 1);

      const p00 = parts[i00];
      const p10 = parts[i10];
      const p01 = parts[i01];
      const p11 = parts[i11];

      const s00 = src(i00);
      const s10 = src(i10);
      const s01 = src(i01);
      const s11 = src(i11);

      // 三角形 1: 00-10-01
      drawTriangle(
        ctx, img,
        s00[0], s00[1], s10[0], s10[1], s01[0], s01[1],
        p00.x, p00.y, p10.x, p10.y, p01.x, p01.y,
        grow,
      );
      // 三角形 2: 10-11-01
      drawTriangle(
        ctx, img,
        s10[0], s10[1], s11[0], s11[1], s01[0], s01[1],
        p10.x, p10.y, p11.x, p11.y, p01.x, p01.y,
        grow,
      );
    }
  }

  if (wire) {
    ctx.save();
    ctx.strokeStyle = 'rgba(90,60,160,0.28)';
    ctx.lineWidth = 0.5;
    ctx.beginPath();
    for (let r = 0; r <= rows; r++) {
      for (let c = 0; c <= cols; c++) {
        const p = parts[idx(c, r)];
        if (c === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
    }
    for (let c = 0; c <= cols; c++) {
      for (let r = 0; r <= rows; r++) {
        const p = parts[idx(c, r)];
        if (r === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
    }
    ctx.stroke();
    ctx.restore();
  }
}

/** 不形变时直接整张画（部件完全静止时省掉逐三角形开销） */
export function drawStatic(ctx, img, offset, pr = 1) {
  ctx.drawImage(img, offset.x, offset.y, img.width / pr, img.height / pr);
}
