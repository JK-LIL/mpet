# Mera · 动效 Lab

一个零依赖的软体动效实验台：把设定稿里的 Mera 切成部件，用**真物理**（PBD 质点弹簧网格）驱动，
重点是**可以用手指在脑袋、耳朵、尾巴上滑动、按下去、拖着走、松手回弹**，
并且被摸的时候会有属于 Mera 的性格反应。

设计母版仍然是 `design/hd/mera-hd.svg`（矢量），Lab 里跑的是从它导出的部件位图；
改了母版重新导出即可，位置、配色、毛发细节都不用重画。当前母版是 **r7**（默认睁眼；
新增了一个隐藏的 `closed-eyes` 矢量层和两只眼睛的具名组）。

当前是 **13 个独立部件**（12 个软体 + 1 个静态阴影）：眼/口/腮红拆开、
睁眼与闭眼拆成两件，耳朵下压和尾巴特化、快速抚摸时的伸脖子 + 闭眼都已接入。

---

## 2026-12-15 这轮新增

1. **斜向网格修复**：优先使用 WebGL2 网格渲染，整张部件网格一次光栅化，
   共享边只画一次，不再有 Canvas 2D 逐三角形裁剪的接缝/重复合成。
   Canvas2D 保留为退路（`?renderer=canvas` 可强制对比）。
2. **摸头 / 摸耳时耳朵下压**：以耳根为轴转动左右耳，摸哪只耳朵那侧下压更多；
   松手后回弹。面板可调「耳朵下压」。
3. **摸尾巴特化**：命中检测识别尾巴；摸尾巴时尾巴快速摇摆 + 绕着手指卷，
   Mera 会偏头看向尾巴、耳朵竖起轻颤，并冒出粉/紫爱心。
4. **快速抚摸伸脖子 + 闭眼**：在头/耳上以 > 500 CSS px/s 持续约 0.1 秒触发；
   头向上/向手的方向抬起约 27px（拉开颈部），眼睛压成缝后换成闭眼线稿。
5. **眼睛拆分**：`face` 只留腮红和口鼻，新增 `eyes-open` / `eyes-closed`；
   闭眼来自矢量母版的 `closed-eyes` 隐藏层（r7），可以继续复用于眨眼。

---

## 怎么跑

```bash
# 0) 想直接双击打开？用单文件版（无需服务器）
node tools/bundle-lab.mjs      # → dist/mera-lab.html

# 1) 从设计稿导出部件（改了 SVG 才需要重跑）
node tools/export-parts.mjs

# 2) 起一个静态服务
python3 -m http.server 8910 --bind 127.0.0.1

# 3) 浏览器打开
open http://127.0.0.1:8910/lab/index.html
```

本机的无头 Chromium 在 Android PRoot 下跑 WebGL 会丢失上下文（详见「无头 WebGL」一节）。
需要无头截图 / 验证时用：

```bash
cd /root/work/mpet
node tools/check-headless-gl.cjs /tmp/mpet-gl-check

# 或在脚本里复用启动器：
# const { launchChromium } = require('./tools/check-headless-gl.cjs');
# const browser = await launchChromium();
```

---

## 目录

```
lab/
  index.html            实验台页面
  css/lab.css           样式与调参面板
  js/
    config.js           默认参数 + 面板 schema + 网格密度
    loader.js           加载部件 SVG → 按 alpha 自动裁剪成位图 + 低分辨率命中掩码
    scene.js            部件装配、父子跟随关系、根部权重
    physics.js          SoftMesh：Verlet + PBD 距离/面积约束 + 手指接触
    gl.js               WebGL2 三角网格渲染器（优先路径）
    warp.js             三角网格贴图变形（Canvas 2D 退路）
    reactions.js        被摸之后的性格反应（头发/耳朵/尾巴/呆毛）
    main.js             主循环、输入、命中检测、UI、调试探针
  assets/parts/         导出产物（13 个部件 SVG + parts.json）
  dev-zoom.html         局部放大镜（看细节用）
  dev-stack.html        纯 <img> 叠图（回归检查：导出是否还拼得回去）
  dev-mobile.html       手机视口预览（390×844 两个 iframe）
  NOTES.md              调研笔记与根因记录
dist/mera-lab.html      单文件版（CSS + 部件 + 代码全部内联，file:// 可直接打开）
tools/export-parts.mjs  设计稿切部件
tools/bundle-lab.mjs    打包单文件版
tools/check-headless-gl.cjs 无头 WebGL 验收 + 可复用的 launchChromium()
tools/swiftshader-proot.c    Android PRoot 的 SwiftShader mmap 兼容库源码
```

---

## 部件与骨架

设计稿的图层不是随便分的，正好对应一套骨架。`ahoge` 图层里的三个具名子组
（`springCurls` / `sweptWings` / `partedLocks`）也被拆成三件，所以头发能分开动：

| 部件 | 来源 | 运动方式 |
|---|---|---|
| `shadow` | ground-shadow 图层 | 静态 |
| `tail` | tail 图层 | 链式摆动；摸尾巴时额外卷动、加速摇 |
| `haunches` | haunches 图层 | 跟随身体 |
| `ears` | ears 图层 | 一张纹理 + 两个耳根轴；左右各自下压、跟随头 |
| `body` | body 图层 | **主软体，一切的根**；头区跟随 headPose，其余可被手指按进去/拖走 |
| `chest-ruff` | chest-ruff 图层 | 软跟随（带滞后） |
| `limbs` | limbs 图层 | 前爪；跟随身体，自己几乎不被拖 |
| `face` | face 图层 | 腮红 + 口鼻；高刚度跟随，避免“橡皮脸” |
| `eyes-open` | face 图层 · `eyeLeft` / `eyeRight` | 睁眼；跟随头，快速抚摸时纵向压扁并淡出 |
| `eyes-closed` | closed-eyes 隐藏图层 | 闭眼线稿；闭眼时淡入 |
| `ahoge` | ahoge 层 · `springCurls` | 呆毛；最软，弹簧摆动 |
| `hair-wings` | ahoge 层 · `sweptWings` | 两侧长发；跟头走、被手带着走，发梢最活 |
| `hair-locks` | ahoge 层 · `partedLocks` | 中分空气刘海；比两侧稳一点，发梢滞后 |

绘制顺序严格照 SVG 的 z 序（`ahoge` 在下，两侧长发、中分刘海依次在上面）。
`?static=1` 会按这套顺序以静止位姿叠回去。

### 耳朵是一张网格，两半各转各的

`ears` 仍然是同一张位图（耳朵中间本来就没有颜料）。每个网格点在
`driveEars()` 里根据 `ox` 分成左/右两半：

- 左耳以 `(304,344)` 为轴逆时针转，右耳以 `(424,344)` 为轴顺时针转；
- 旋转角的来源是 `mood.earL` / `mood.earR`，再乘面板「耳朵下压」；
- 耳根附近还有身体跟随的位移，所以头歪的时候耳朵不会脱离头；
- 头部（不要求正好点到耳朵）被摸时两耳都下压；点中某只耳朵则该侧下压更多，
  另一侧只轻轻跟一点；摸尾巴时反而是轻微竖起。

### 眼睛的睁 / 闭

- `eyes-open` 是两整只睁眼（保留了母版里的 `irisStudy`，供设计稿的细节小图继续引用）；
- `eyes-closed` 来自 r7 的隐藏矢量层：上挑的松弛眼线、外眼角睫毛、眉形和轻眼窝阴影；
- 闭合时先用 WebGL 的 `uSquash` 把睁眼绕 `y=459`（跟着头部位移）纵向压成一条缝，
  再用很短的交叉淡入换成闭眼；Canvas2D 退路用同样的 2D 变换；
- 这轮只把闭眼接在快速抚摸上；睁/闭两件已经拆好，后续可以直接接眨眼。

---

## 渲染

### WebGL2 网格渲染（默认）

每个部件是一张纹理，节点位置 + UV + 索引只上传一次，每帧只更新顶点位置：

- 共享边由 GPU 正确处理，**没有接缝，也没有半透明像素重复合成**；
- 外轮廓用 MSAA，纹理用 mipmap（1.5× 超采样在手机上缩小时不闪）；
- 透明底由 `premultipliedAlpha` + `ONE, ONE_MINUS_SRC_ALPHA` 合成；
- 呼吸是顶点着色器里的整体缩放，静止部件画 2 个三角形，形变部件画网格；
- 指针圈、调试网格、尾巴爱心画在独立的 2D `#overlay` 上，不参与变形；
- 眼睛开合、眼睛压扁是逐部件 uniform（`uAlpha` / `uSquash`）。

### 为什么之前碰一下就有斜向网格

Canvas 2D 版是「逐三角形 `clip + drawImage`」。相邻三角形必须重叠（`grow`）才能盖住
裁剪边缘的抗锯齿细缝，但重叠处会把半透明像素合成两次；而且两个三角形在重叠带里用的是
各自外推的纹理坐标，毛流/腮红越细越容易看出三角形边界。把 `grow` 从 1.005 调到 1.04
只是让线从“细缝”变成“重影”，无法根治。实测（`?probe=tilt&only=face`）只在走三角形时出现，
`?static=1` 的整张绘制完全干净。

现在 WebGL2 负责无接缝绘制；Canvas 2D 只在 WebGL2 不可用或上下文丢失时自动接管
（屏幕上仍能跑，只是斜向网格会回来）。可以用 `?renderer=canvas` 强制对比。
Canvas 2D 退路的 `?grow`、`?static` 仍然保留用于诊断。

### 固定叠层

- `#stage` 是内容 canvas（WebGL 或 Canvas2D）
- `#overlay` 是 2D 覆盖层：指针圈、调试网格、爱心
- `#panel` / `#hud` / `#hint` 的 `z-index` 高于覆盖层，爱心不会画到 UI 上

### 无头 WebGL

在本机 Android PRoot 里，SwiftShader 将 `/memfd:swiftshader_jit` 从 RW 改为 RX 时
`mprotect` 返回 EACCES，GPU 进程会 abort（exit code 6）。`tools/swiftshader-proot.c`
只把这个私有命名映射替换为匿名映射（上游 Android 路径），保留原来的 RW→RX 切换；
`check-headless-gl.cjs` 每次启动时编译它并只对 Playwright 的浏览器进程树设置 `LD_PRELOAD`。
默认 `node` 直接 `chromium.launch()` 在这台机器上仍然会丢 WebGL 上下文；
需要 WebGL 的脚本请用 `launchChromium()`。

本机验收结果：WebGL2 连续 10.005 s（236 帧）、WebGL1 10.021 s（235 帧）均 `lost:false err:0`；
真实 App 里连续跑 10 秒也保持 `isContextLost() === false`。
这个 shim 只适用于当前 arm64 glibc 环境、捆绑 Chromium 和可信本地页面；真机上不需要它。

---

## 物理模型（摘要）

- **积分**：Verlet。位置推进，速度隐含在 `x - px` 里。
- **距离约束**：PBD 结构 / 抗剪切 / 弯曲三种刚度。
- **面积约束**：每个网格格子拆两个三角形，把有向面积往静止面积拉，
  专门压制“局部被撑大”。接触后再解两次面积约束，避免一帧放大。
- **手指导入**：按压沿“手指 → 身体内部”，拖动才跟手指位移；头发另有 `tipFlow`；
  每个子步只施加一次接触；位移上限 `maxPush × clampScale` 防止拖塌。
- **父子跟随**：子部件采样父级在该点的位移，权重从根到梢递减，产生滞后和甩动。
- **命中检测**：部件加载时生成 ~220px 的 alpha 掩码。按下时从上到下检查可见部件的
  颜料（并反推网格位移），得到 `head / ear-left / ear-right / tail / body / paw / none`；
  指针中心没压到颜料时再向外补一圈 18px，避免快速掠过的笔画从毛尖边缘掉触。
- **性格状态机**：`mood.fast` / `mood.eyes` / `mood.tail` / `mood.earL` / `mood.earR`
  由速度、部位、触摸状态驱动；面板上的 `earFold` / `tailPet` / `fastPet` 在应用时乘入。
- **摸尾巴**：`reactions.js` 把尾巴的摆动加快，并在触点附近加切向旋流 + 朝手指的收拢；
  同时头偏向尾巴、耳朵轻微竖起抖动、生成爱心粒子。粒子大小和漂移按 `cam.dpr / cam.s`
  换算成固定屏幕尺寸。
- **快速抚摸**：屏幕 CSS 速度阈值 **500 px/s**，连续约 0.1 秒触发；速度来自
  `pointermove` 事件时间戳（不依赖帧率），帧间位移作为探针/掉帧时的补充。
  速度停止后事件速度在 300ms 内衰减；触发后 `fastHold` 保留 0.5 秒，避免每两下之间闪回。
  触发时 `headPose.y` 目标最大 -27px、`headPose.x` 再向手靠 5px；停手后弹簧回弹。
- **为什么是位图不是矢量**：软体要能按任意形变弯曲，矢量路径做不到；
  运行时把部件光栅化后用三角网格做变形，矢量母版保留在 `design/` 下。

### 为什么旧版像“放大镜”

旧版接触是“以手指为中心、把圆内质点径向往外推”，数学上就是一个局部膨胀场。
实测（按压 90 帧，触点 1.2R 内身体三角形面积比）：

| | 平均 | 最小 | 最大 | 身体最大位移 |
|---|---|---|---|---|
| 旧版（径向推开） | 1.025 | 0.371 | **1.931** | 21.7 px |
| 现在（往内压 + 面积保持） | 0.994 | 0.962 | 1.020 | 11.8 px |

旧版局部面积最大 1.93 倍，所以像罩了个放大镜；新模型压到 1.02 倍。
详情、来源和业界做法见 [`NOTES.md`](NOTES.md)。

---

## 调参面板

| 分组 | 参数 | 说明 |
|---|---|---|
| 软体手感 | 结构刚度 / 抗剪切 / 弯曲刚度 / 面积保持 / 阻尼 / 迭代次数 / 重力 | 改整体手感。面积保持从 0 调到 1，越高越不容易被撑大 |
| 摸头 | 手指半径(px) / 按压力度 / 拖动摩擦 / 最大形变 | 半径用**屏幕像素**定义；按压力度是往内压的力度 |
| 呼吸 | 幅度 / 速度 | 渲染级整体缩放 |
| 性格反应 | 耳朵下压 / 尾巴反应 / 快速抚摸反应 | 0 可单独关掉某种反应；1 为默认；>1 更夸张（耳朵/脖子/尾巴都有物理上限） |
| 部件跟随 | 头发跟随 / 发梢滞后 / 头发摆动 / 耳朵跟随 / 耳尖滞后 / 尾巴跟随 / 尾尖滞后 / 呆毛跟随 / 呆毛尖滞后 | 滞后越大越有毛的拖拽感 |

底部还有**网格精度**（省电 / 标准 / 细腻）——手机上卡就把精度调低，会重建网格。
存/读参数走 localStorage；URL 临时覆盖：

```
?set=earFold:0.6,tailPet:0,fastPet:0
?set=pressForce:80,radius:90,kArea:0
```

---

## 调试探针

探针固定步数跑完后会**冻结模拟**（`state.frozen`），截图和验收不受 rAF 继续演化影响。

| URL | 作用 |
|---|---|
| `?probe=press&steps=140` | 按住头顶 140 帧（耳朵下压、头沉） |
| `?probe=drag&steps=150` | 从左到右拖一遍 |
| `?probe=release&steps=120` | 按下再松手，看回弹 |
| `?probe=verify` | 按→松→观察；输出身体/全部最大形变、4s 残余、回弹轨迹 |
| `?probe=bench` | 同步跑 40 帧，输出静止态/按压态的物理与渲染耗时 |
| `?probe=dragdown&steps=120` | 按住头顶一路往下拖 300px（复现手机崩坏手势） |
| `?probe=tilt&steps=120` | 按住头顶左侧，验证只有头歪、身体不动 |
| `?probe=sweep&steps=90` | 轻按 + 快速来回抚过（会触发快速抚摸） |
| `?probe=auto&steps=120` | 自动慢速摸头（耳朵下压、不闭眼） |
| `?probe=ear&steps=90` | 慢慢摸左耳，验证单侧下压 |
| `?probe=tail&steps=100` | 顺着尾巴往上摸，验证摇尾/卷尾/爱心/耳朵竖直 |
| `?probe=fast&steps=90` | 在头顶快速来回，验证伸脖子 + 闭眼 |
| `?renderer=canvas` | 强制 Canvas2D 退路 |
| `?px=364&py=480` | 指定探针的触点（世界坐标） |
| `?set=kArea:0,pressForce:80` | 临时覆盖任意参数 |
| `?hide=face,chest-ruff` | 临时隐藏某些部件 |
| `?mesh=1` | 显示网格 |
| `?static=1` | 强制静止位姿绘制（验证部件拼装/对照接缝） |
| `?only=ears` | 只画某个部件 |
| `?info=1` | HUD 打印每个部件的最大形变、zone、mood、render 时间 |
| `?debug=1` | 把 `scene / P / pointer / mood / simulate / glRenderer / hitTestAt` 等挂到 `window.__mera` |

### 当前实测

无头 Chromium 153 + SwiftShader（软件渲染，1280×900；只作相对参考）：

```
BENCH idle  3.4ms/帧（sim 3.1 / draw 0.27）    ← 三次 3.27~3.48
      press 5.8ms/帧（sim 5.4 / draw 0.43）    ← 三次 5.48~6.03
```

（上一版 Canvas2D：idle 5.29ms / press 16.37ms；WebGL2 把最贵的逐三角形绘制移出了 CPU。）

```
VERIFY 身体按压 11.8px（全部最大 95.9px，含耳朵下压）
       松手 4s 残余 0.00px
       回弹轨迹(每帧) 73.2 → 60.6 → 50.0 → 37.3 → 27.8 → 16.2 → 5.8 → 0.4 → 0.0
```

- 摸头（`auto`，慢速）：`ears` 最大位移约 61px，眼睛保持睁开；
- 摸耳（`ear`）：`earL≈0.97 / earR≈0.30`，`ears` 最大位移约 150px；
- 快速抚摸（`fast`）：`headPose.y = -27px`，`eyes = 1.00`，`ears` 约 1.01；
- 摸尾巴（`tail`）：尾巴最大位移约 20px、画面里同时有 5 个爱心、耳朵 `-0.09`（轻微竖起）；
- 直接触发 `glRenderer` 连续 10 秒：`isContextLost() === false`，无 pageerror。

---

![静止（WebGL2，无接缝）](shots/01-idle.png)
![按住头顶：耳朵下压、头沉下去](shots/02-press.png)
![竖屏](shots/03-mobile.png)
![摸左耳：只有该侧大幅下压](shots/04-ear.png)
![摸尾巴：摇尾、偏头、竖耳、爱心](shots/05-tail.png)
![快速抚摸：抬头伸脖子、闭眼](shots/06-fast.png)

---

## 已知限制 / 下一步

- **WebGL2 直接支持**；没有 WebGL2 或上下文丢失时会原地退回 Canvas 2D，画面仍可交互，
  但斜向网格接缝会回来（这是退路，不是默认路径）。没有单独实现 WebGL1 渲染器。
- 闭眼是“纵向压扁 + 矢量闭眼线稿切换”，不是真正的眼睑几何；眨眼和注视还没启用
  （两件眼睛已拆好，后续可直接接计时器/眼球部件）。
- 快速抚摸是**状态反应**（抬头 + 闭眼），不是完整的 Live2D 表情混合；
  “伸脖子”是 2D 头部抬起 + 颈部网格拉伸，没有独立的脖子骨骼/侧面视图。
- 耳朵下压是在单张 `ears` 网格上按左右半边做目标旋转；如果以后要耳朵根部单独建模，
  可以再拆成左右两件。
- 尾巴特化是尾巴网格的旋流/摇摆 + 头/耳/爱心组合反应；不是逐根毛发或尾巴抓取 IK。
- 爱心是 overlay 上的 2D 粒子，不参与物理；快速连续抚摸时最多同时 28 个。
- 摄像机仍是 contain 适配；竖屏手机上角色偏小，要另做竖构图。
- 手摸目前是单指；多指/双手同时摸需要把 `pointer` 改成数组。
- 无头 WebGL 的 `LD_PRELOAD` shim 只适用于当前 Android PRoot + arm64 glibc 环境；
  真机不需要，也不要在非可信页面上用它。
