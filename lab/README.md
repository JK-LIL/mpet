# Mera · SVG 母版与 GPU 动效实验室

当前候选保留 SVG 美术母版，提供 WebGL2 二维纹理网格和 SVG 两条绘制路径。物理网格每帧只提交顶点位置，复用纹理、UV 和索引，不再把密集毛丝展开为动态 SVG 路径。口鼻和眉眼使用首次加载时生成的表情图集，最多四帧预乘 alpha 插值，共用头部姿态。原生 SVG 渲染器作为明确提示的回退和对照保留。

用户在 Adreno 730 的原生浏览器环境提供了 WebGL2、rAF 120 FPS 的截图，并报告稳定 120。它是该设备的用户现场结果，不是覆盖所有手机与互动场景的实验室保证。容器测试仍使用 SwiftShader 软件通道。页面「渲染详情」显示实际 GL 设备名称及检测到的软件渲染迹象。

## 先试一下

下载 [当前单文件](../dist/mera-lab.html)，用浏览器直接打开。离线文件只包含 SVG 部件、触摸区域、图集布局、样式和脚本，不携带 PNG。首次进入 WebGL2 前会显示加载条，现场生成部件与表情纹理。默认「自动」探测 WebGL2；发现 SwiftShader 等软件图形迹象时，不解码/上传整套纹理，自动使用 SVG 并说明原因。没有软件名称仍只标为硬件状态未知。调参面板可切换自动、强制 WebGL2 和原生 SVG；URL 加 `?renderer=gpu` 可强制 WebGL2 对照，`?renderer=svg` 可直接使用 SVG。WebGL 不可用或资源失败时显示原因并回退。资源准备完成后再测帧率。

[封存的 r11 SVG 提速版](../dist/mera-r11-svg.html) SHA-256 为 `f570a0b22bf68f99d0cc836ed78fcc02d79169e0623fd978159b57ea5c5546d1`。另保留 [r10 初版 SVG](../dist/mera-r10.html) 和 [r9 对照版](../dist/mera-r9.html)。旧版本都能独立打开。

- 慢慢摸头，两耳会放低。轻揉一只耳朵时，同侧会压得更低。快速往返抚摸头部时，Mera 会抬头闭眼。
- 碰一下尾巴，等她收起来，再追着可见的尾羽摸。快速来回蹭几下，她会眨眼、抿嘴，露出气鼓鼓的表情。手指移开后，尾巴试探着回到原位。
- 轻轻抚摸左右前脚，Mera 会享受地合眼，双颊泛红、羞纹加深。上方毛茸茸的圆球和下方爪垫都可以直接抓，拉动时一起连续变形，不只爪垫在伸。轻中幅拉动不会一碰就生气，明显拉远并持续用力拽才会微恼。松开后会果冻般回弹；回弹中按住当前圆球或爪垫即可接管，再拖动会打断旧回弹、跟随新方向。左右脚分别响应，顶缘仍连在身体上。
- 按住脸颊并缓慢拖动，观察触点附近的毛流和轮廓。打开「网格」可以看到控制形变的质点。
- 通过调参面板检查表情的中间状态，手动预览归零后让触摸接管。用「保存」和「读取」在当前浏览器中保存、恢复设置。

## Android WebView 嵌入

离线页也供安卓 WebView 使用。`?embed=avatar` 只留透明角色画面，宿主裁圆并处理点击，并用 `window.meraAvatarSetState(...)` 切换状态。`?embed=pet&theme=light|dark` 铺满整个 WebView，背景透明，底色和底部按钮由宿主绘制，HUD、调参面板、提示、指针环和加载条全部不显示；`theme` 写入 `html[data-theme]`，角色素材不随主题变色。互动页默认使用低开销的原生 SVG（不生成 WebGL 纹理，`?renderer=gpu` 仅用于对照），忽略本地保存的画面缩放，窗口尺寸或横竖屏变化后按 contain 重新构图；常见竖屏构图保持原 Lab 的取景，只有底部空间不足以容纳前爪最大下拉时才在横屏等场景缩小并略上移画面，保留摸头、揉耳、逗尾巴、拉爪回弹等完整触摸互动和原 Lab 的屏幕坐标换算。两种嵌入都在完整首帧后添加 `html.is-ready`、写入 `html.dataset.meraReady = 'true'` 并派发 `mera-ready`，宿主据此显示 WebView；普通 Lab 不受影响。

## GPU 资源与画质预算

九个非面部动件和地面阴影按 2× 从 SVG 绘制为内存 canvas，保留透明柔边。眉眼与口鼻按固定采样参数生成五页图集，最大页边 1982 px。不把结果编码为 PNG/Base64；直接上传 WebGL，保留源 canvas 供上下文恢复。生成分批让出主线程，加载期间暂停互动模拟，完成后进入游戏。失败、取消或选择 SVG 时退出加载界面。

这减少的是下载体积，不是最终纹理尺寸：原有纹理基级约 85.37 MiB，含非图集 mipmap 约 93.90 MiB；脚部表情另复用一张 342×114 双槽内存 canvas（RGBA8 约 152.3 KiB，羞红/羞纹与热红两槽，CPU 源画布和 GPU 上传各一份名义像素存储，不扩展原有表情主图集轴），源画布和浏览器绘制缓存另占内存。生成时只保留最终图集和当前待绘 SVG 图像，不像离线导出那样保留数百份 ImageData。首次启动需要计算时间，本轮未加入跨次 IndexedDB 缓存。放大视图仍是有限分辨率纹理，细毛和表情边缘比原 SVG 更柔。

仅修改 JS/CSS 时重建单文件即可。改 SVG 或表情绘制逻辑后，须先重导出两类资源，再打包：

```bash
node tools/export-gpu-assets.cjs
node tools/export-expression-atlas.cjs
node tools/bundle-lab.mjs
```

导出工具仍用于维护裁剪边界、图集布局和旧 PNG 基线；单文件构建不内联这些 PNG。运行时只在加载阶段栅格化 SVG，正常互动不逐帧生成图片。无 WebGL2、贴图过大、资源缺失或上传失败时回退 SVG 并显示原因；上下文恢复后在同一 canvas 重建资源，互动场景继续沿用。

## r11 SVG 历史帧率实测

打开新版，等角色出现后点击左上角「实测 5 秒」。保持这个页面在前台，可以一边测一边按压、快摸或追尾。也可以先打开「自动摸头」，再开始测量。建议用相同浏览器、设备、缩放和精度重复对比，关闭网格。定格探针会停止模拟，只适合看画面。

- FPS 取自实际 `requestAnimationFrame` 时间戳，反映浏览器回调节奏。60 Hz 屏幕每次刷新的时间预算约为 16.7 毫秒。
- P95 表示 95% 的帧间隔不超过的时间。观察它和超过 25 毫秒的帧数，能发现平均速度掩盖的停顿。
- 模拟和渲染 JS 均值显示每次回调消耗的 JavaScript 时间。浏览器的后续绘制、合成和物理屏幕呈现仍有额外开销。

呼吸缩放由浏览器合成整个 SVG 舞台。九个软体部件复用最近一次精细绘制的形状，小动作只更新整体变换，局部变形明显时再更新路径、裁剪和渐变。按住、快速往返与松手时精度会随动作变化。表情曲线和真实触摸识别仍逐帧运行。`?probe=...` 定格会使用逐点模式，所以需要同时检查实时手势。

最新软件渲染标准档五秒测试为待机 59.8、自动摸头 59.2、慢摸 56.2、快摸 57.8、追尾与回位 49.4 FPS。前版追尾为 47.6 FPS，同机专项前后对照为 47.8→53.4 FPS，不同轮次有波动。所有场景至少 60 FPS 的目标尚未达到。[性能摘要](performance-r11.json)记录了相同手势下的旧版对照。[五秒实测界面](shots/12-r11-fps-sample.png)展示浏览器现场采样入口。

## 运行和构建

源页面需要从 HTTP 加载部件。以下命令都从项目根目录执行。

```bash
python3 -m http.server 8910 --bind 127.0.0.1
# 浏览器打开 http://127.0.0.1:8910/lab/index.html
```

`lab/dev-stack.html` 使用运行时加载器在 1280×900 原始坐标下显示微笑造型，适合查看部件接缝。`lab/dev-mobile.html` 可并排查看 390×844 的待机和按压画面。

仅改程序或样式时，执行 `node tools/bundle-lab.mjs` 即可更新 `dist/mera-lab.html`。改美术前，在 `design/hd/revisions/` 下为新版本建立独立目录，保留旧版。母版与导出部件的绘制顺序由 `tools/export-parts.mjs` 管理。修改母版后按以下顺序重建。

```bash
node design/hd/build-mera-hd.mjs
node tools/export-parts.mjs
node tools/export-hit.cjs
node tools/bundle-lab.mjs
```

### 用同一个姿态检查表情

先把「画面缩放」调到 1.5 倍，滑动「微恼」及「闭眼」看五官的几何变化。「还原」回到默认构图。放大到 2.5 倍时，画面会聚焦脸部，尾巴和身体可能在视口外。

在网址末尾加 `?probe=idle&steps=1&set=breathAmp:0,viewZoom:1.5,expressionPreview:0.5,eyePreview:0.25`，可定格检查微恼和半闭眼之间的过渡。`expressionPreview` 与 `eyePreview` 均在 0 到 1 之间，设为 0 就交还给自然反应。原生 SVG 使用 [r10 矢量母版](../design/hd/mera-hd.svg)。对照版的 r9 母版造型相同，r10 为表情路径加上了 34 个 `data-expr` 定位标记。

### 重建触摸数据

`tools/export-hit.cjs` 在构建阶段用浏览器离屏采样，按行压缩触摸区域。源码页和离线包运行时都只读取 `hit.json`，不需要现场绘制任何位图。`node tools/bundle-lab.mjs` 只读取已生成的资源，无需启动浏览器。离线包使用现代浏览器的原生 ES 模块与 import map。

## 代码地图

| 入口 | 职责 |
|---|---|
| `lab/index.html`、`lab/css/lab.css` | 原生 SVG 舞台、触摸层、中文控制面板 |
| `lab/js/loader.js` | 读取部件和触摸数据，处理 SVG 引用及同名 ID |
| `lab/js/scene.js`、`lab/js/physics.js` | 装配父子跟随关系，解算 Verlet 质点和结构、剪切、弯曲、面积约束 |
| `lab/js/reactions.js` | 分析追蹭笔画，决定尾巴避让方向和回位时机，驱动耳朵、头发等次级动作 |
| `lab/js/paw-reactions.js` | 左右脚捕获、轻抚/拉拽判别和果冻拉伸、回弹、衰减晃动 |
| `lab/js/paw-expression.js` | 将脚部享受/害羞/生气状态合成为共享表情与轻量腮红，供两渲染后端使用 |
| `lab/js/main.js` | 输入、触摸部位、头部姿态、参数、交互时间、调试探针 |
| `lab/js/gpu-render.js` | WebGL2 纹理网格、图集预乘混合、设备诊断和上下文恢复 |
| `lab/js/gpu-expression.js`、`lab/js/gpu-assets.js` | 表情帧选择、共享头部仿射与首次纹理生成调度 |
| `lab/js/gpu-generate-static.js`、`lab/js/gpu-generate-expression.js` | 从原 SVG 生成内存纹理与表情图集，提供真实进度和取消 |
| `lab/js/svg-render.js` | SVG 对照的镜头、呼吸与部件显示，根据网格生命周期复用绑定 |
| `lab/js/svg-deform.js` | 把局部形变映射到轮廓、毛流与裁剪路径 |
| `lab/js/svg-expression.js` | 驱动眼睛、眉毛、口鼻及脸颊 |
| `lab/js/config.js` | 默认值、面板范围与各部件的网格密度 |

### 从触摸到画面

1. 输入位置从屏幕 CSS 像素逆变换到 1280×900 的美术坐标。手势速度按屏幕像素计算，避免竖屏缩放改变触发难度。
2. 从上层查找触点下的部件。触摸区域单独预计算，保留透明背景、毛尖和内部空隙。大幅躲避后的尾巴使用变形网格反查，避免在原位摸到已经躲开的尾巴。
3. 头部和左右耳根提供目标姿态。软体约束控制局部压缩与跟随，手指每个子步施力一次。尾巴的主动位移与自身软体位移分开计算。
4. 脚部在按下时锁定原稿左/右侧，使用屏幕 CSS 距离和世界距离的双门槛判断强拽：默认同时超过 64 CSS px 与 100 世界单位并持续约 0.18 秒，才平滑进入生气；不读取或假装知道手指真实用力。软拉伸与生气解耦，轻中幅度也能拉伸回弹，短距离快速摩擦不会仅因速度高而生气。大幅变形后按三角网格反查完整前脚实体轮廓（上方毛口/圆球与三趾），不再只认趾垫。轮廓来自美术母版并与 alpha 相交，脚影、中央胸毛、后胯均不作为前脚。固定根边约 y=680，球腹到趾端连续加大软变形，不随精度档位向下吸附网格行。回弹重新按下时，除当前准确命中外，还用最近两份实际提交的脚掌网格（100 ms 内）和窄轮廓邻域补偿视觉/输入时差；当前其他部位始终优先，不扩大成背景热区。脚部偏移在 PBD 前撤除、后叠加，左右独立，释放后使用阻尼弹簧继续回弹；同时补偿 Verlet 前一位置，避免把美术偏移误当额外速度。
5. WebGL2 使用同一物理网格绘制生成的纹理；表情图集共用头部仿射，命中同步取逆矩阵。SVG 对照仍绘制变形曲线。命中数据不作为绘制纹理使用，可见细毛与语义命中边缘可能相差少量像素；GPU 三角插值与 SVG 路径近似也不保证大形变时逐像素相同。

## 调参面板

| 分组 | 参数 | 说明 |
|---|---|---|
| 画面缩放 | `viewZoom` | 0.8 到 2.5 倍，1 为默认整身视角 |
| 表情预览 | `expressionPreview`、`eyePreview` | 单独控制微恼和闭眼预览，两个滑杆可一起拖动 |
| 软体手感 | 结构刚度 / 抗剪切 / 弯曲刚度 / 面积保持 / 阻尼 / 迭代次数 / 重力 | 改整体手感。面积保持从 0 调到 1，越高越不容易被撑大 |
| 摸头 | 手指半径(px) / 按压力度 / 拖动摩擦 / 最大形变 | 半径用**屏幕像素**定义；按压力度是往内压的力度 |
| 呼吸 | 幅度 / 速度 | 渲染级整体缩放 |
| 性格反应 | 耳朵下压 / 尾巴反应 / 快速抚摸反应 | 0 可单独关掉某种反应；1 为默认；>1 更夸张（耳朵/脖子/尾巴都有物理上限） |
| 部件跟随 | 头发跟随 / 发梢滞后 / 头发摆动 / 耳朵跟随 / 耳尖滞后 / 尾巴跟随 / 尾尖滞后 / 呆毛跟随 / 呆毛尖滞后 | 滞后越大越有毛的拖拽感 |

底部还有**网格精度**（省电 / 标准 / 细腻）——手机上卡就把精度调低，会重建网格。
「保存」和「读取」使用 localStorage；URL 临时覆盖：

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
| `?probe=bench` | 同步跑 40 帧，输出静止态/按压态的物理计算与 DOM 更新耗时，未包含完整绘制时间 |
| `?probe=dragdown&steps=120` | 按住头顶一路往下拖 300px（复现手机崩坏手势） |
| `?probe=tilt&steps=120` | 按住头顶左侧，验证只有头歪、身体不动 |
| `?probe=sweep&steps=90` | 轻按 + 快速来回抚过（会触发快速抚摸） |
| `?probe=auto&steps=120` | 自动慢速摸头（耳朵下压、不闭眼） |
| `?probe=ear&steps=90` | 慢慢摸左耳，验证单侧下压 |
| `?probe=paw-pet&steps=100` | 轻抚左脚，检查享受合眼、羞红和脚掌轻蜷 |
| `?probe=paw-pull&steps=100` | 抓住左脚拉伸，检查果冻形变和脸红生气 |
| `?probe=paw-release&steps=100&release=14` | 拉脚后松手，定格第 14 个回弹步；可改 `release` 检查衰减 |
| `?probe=paw-pull&steps=100&px=457&py=768` | 用同样流程检查右脚（`px`/`py` 为原稿世界坐标） |
| `?probe=tail&steps=100` | 轻触尾巴，验证主动躲避且仍保持笑脸 |
| `?probe=rub&steps=100` | 快速来回蹭尾巴，验证微恼表情 |
| `?probe=rub&steps=100&release=120` | 追蹭后松手 2 秒，确认尾巴回位、笑脸恢复 |
| `?probe=fast&steps=90` | 在头顶快速来回，验证伸脖子 + 闭眼 |
| `?px=364&py=480` | 指定探针的触点（世界坐标） |
| `?set=kArea:0,pressForce:80` | 临时覆盖任意参数 |
| `?hide=face,chest-ruff` | 临时隐藏某些部件 |
| `?mesh=1` | 显示网格 |
| `?static=1` | 强制静止位姿绘制（验证部件拼装/对照接缝） |
| `?only=ears` | 只画某个部件 |
| `?info=1` | HUD 打印每个部件的最大形变、zone、mood、render 时间 |
| `?debug=1` | 把 `scene / P / pointer / mood / simulate / svgRenderer / hitTestAt` 等挂到 `window.__mera` |

## 新版截图

下面三张取自同一个离线文件，微恼值从左到右为 0、0.5、1。

![微恼参数对照](shots/11-native-expression.png)

[手机尺寸的笑脸](shots/09-native-mobile.png) · [追蹭尾巴的微恼表情](shots/10-native-rub.png) · [渲染说明与性能数据](NOTES.md#r10-软件渲染对照)

## 自动化验证

脚部互动专项：

```bash
node --test tools/test-paw-reactions.mjs tools/test-paw-expression.mjs tools/test-paw-regrab.mjs
node tools/check-paw-interaction.cjs /tmp/mera-paw unit bundle
node tools/check-paw-interaction.cjs /tmp/mera-paw-browser svg gpu
node tools/check-paw-interaction.cjs /tmp/mera-paw-tuning tuning-svg tuning-gpu
node tools/check-paw-whole.cjs /tmp/mera-paw-whole candidate svg gpu
node tools/check-paw-whole.cjs /tmp/mera-paw-whole-natural natural svg
```

前两条无需浏览器。浏览器专项串行使用可信 CDP 触控，检查左右轻抚、短距快速摩擦、拉出脚掌后的捕获、释放回弹、腮红输出、取消/精度/缩放清理、头尾回归及 GPU 恢复。软件 GL 的低 rAF 可能跳过回弹第一瓣；实时轨迹保留，另用可信松手后冻结并固定步推进的多帧样张补充形态检查，不把它当作真实刷新率。截图前冻结同一状态，避免异步截图读到停止抚摸后已经半睁眼的下一帧。

轻量包的首次生成验收（分段串行）：

```bash
node tools/check-runtime-generation.cjs /tmp/mera-runtime-generate bundle generate
node tools/check-runtime-generation.cjs /tmp/mera-runtime-fallback auto svg skip failure
```

检查包小于 2 MiB、不含 PNG；强制 WebGL2 生成 631 项并上传；加载进度、模拟暂停、离线请求、取消/失败回退、恢复时不重生成。首次生成测试允许较长就绪等待。像素/触控对照可用 `tools/check-gpu-lab.cjs`，`MERA_QA_CASES` 可筛选用例。下列原生 SVG 历史用例须指定 SVG 封存包或 `renderer=svg`，不能把新的默认 auto 当成旧全 SVG 版。

以下命令复用项目的 Chromium 启动器，在当前 Android PRoot 环境中运行。普通手机打开离线文件不需要这些工具。先让基线和新版分别独占浏览器，避免其他测试同时消耗 CPU。截图和 JSON 报告写入各自的输出目录。

```bash
node tools/check-native-svg.cjs baseline /tmp/mera-r9
node tools/check-native-svg.cjs native /tmp/mera-svg
node tools/check-native-svg.cjs offline /tmp/mera-svg-offline
node tools/check-native-svg.cjs touch /tmp/mera-svg-touch
node tools/check-native-svg.cjs visual /tmp/mera-svg-visual
MERA_QA_BUNDLE=dist/mera-lab.html MERA_QA_COMPARE=/tmp/mera-r9/report.json node tools/check-native-svg.cjs perf /tmp/mera-svg-perf
```

`touch` 单独复查二次追躲与微恼，适合修改尾巴行为后快速验证。性能对照使用浏览器实际回调间隔，区分设备尺寸、精度和手势。`?probe=bench` 只统计程序同步执行的部分。探针定格后画面不再模拟，HUD 显示的刷新频率不能代表动态性能。外部设备的显示刷新率、浏览器版本和 GPU 也会影响最终手感。


持续手势前后对照，避免仅看待机：

```bash
MERA_QA_BUNDLE=dist/mera-r10.html node tools/check-motion-speed.cjs /tmp/mera-r10-motion
node tools/check-motion-speed.cjs /tmp/mera-r11-motion
```

## 互动页性能基准（embed=pet）

`?embed=pet` 的部件级位姿用 CSS `transform` 写入（不再改 SVG `transform` 属性），几何与数值不变，但 Chromium 可以复用已光栅化的部件内容，避免每帧整部件重绘；`getScreenCTM()` 仍反映最终位姿，读取 `getAttribute('transform')` 的旧脚本在 pet 模式应改用 `getScreenCTM()` / `DOMMatrix`。普通 Lab 与头像嵌入保持原属性写法。页面进入后台（`visibilitychange` / `pagehide`）时停掉 rAF 并结束接触，回到前台或 `pageshow` 后从当前姿态继续；`meraReady` / `mera-ready` 的就绪约定不变。

冷启与持续触控前后对照（同机、独占浏览器、只读）：

```bash
node tools/bench-pet.cjs --baseline /tmp/mera-baseline.html --candidate dist/mera-lab.html --out /tmp/mera-pet-bench
```

默认 390×844@2x、无头 Chromium + SwiftShader、`file://` 离线包。冷启每个包先预热 1 次，再取 7 个全新浏览器样本，记录 navigationStart→`mera-ready` 的中位数与最长 long task。持续触控按 idle / head / tail / paw 四场景各 6 s、5 轮交替先后顺序；页面内 rAF 每帧派发一次合成触摸（相当于设备把高频触点合批到每帧），记录 FPS、rAF 间隔中位/P95/最长、慢帧占比、每帧 rAF 回调 JS 耗时和触点 zone 命中率。手势与字段定义见脚本开头注释，结果写入 `<out>/report.json`。无头浏览器的帧率用于同环境前后对比，手机 WebView 的实际帧率需在设备上测量。

本轮在本机无头 Chromium/SwiftShader（390×844@2x，3 轮交替）实测，基线 `006f543` 包（sha256 `04dc4a3c…`）→ 候选包（sha256 `e227763b…`）：

- 冷启 `mera-ready` 中位 635.8→530.9 ms（−16.5%；基线含 1 个 1007 ms 离群样本），最长 long task 中位 375→264 ms。
- 持续触控 FPS 中位：idle 42.7→60.0；head 16.7→33.8（首个冷浏览器轮 19.6，另两轮 33.8/40.9）；tail 16.1→17.6；paw 18.0→48.3。
- 同一批 11 组确定性探针（press/drag/dragdown/ear/tail/rub/fast/sweep/paw-pet/paw-pull/paw-release）在改动前后逐像素一致。

局限：无头软件光栅的绝对 FPS 不能外推真机；head 首个冷浏览器轮明显低于稳态（首次触摸可能承担一次合成层预热）；tail 甩动时左右耳/尾/发丝仍走 `d` 路径回退，仍是重光栅热点；逐部件细粒度仿射回退未纳入本轮。
