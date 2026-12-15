# 调研笔记：摸头为什么像放大镜，头发应该怎么动

（2026-12-15，针对手机反馈：“摸的效果是放大局部，跟个放大镜似的”；“头发和身体摸的时候头发应该有动效”。）

## 1. 旧版为什么像放大镜

旧版的 `SoftMesh.touch()` 是**以手指为中心、把圆内的质点径向往外推**：

```
pushLen = falloff² × press × pressForce
p += normalize(p - finger) × pushLen
```

这在数学上是一个“中心推得最狠、越靠边越弱”的径向位移场。对圆内任意一点，
切向的局部缩放约为 `1 + F / R`。默认参数下 `F = 30`（`maxPush` 截断）、
手指半径 `R = 68`（桌面端；屏幕像素换算到世界坐标），归一化后约为：

```
1 + 30 / 68 ≈ 1.44×
```

也就是手指周围的一圈毛被撑大、中间最明显，看起来就像罩了一个放大镜。
旧版还有两件事在放大这个现象：

- 摩擦（拖动）会叠加径向位移，且在 4 次约束迭代 × 2 个子步里重复施加；
- Canvas 2D 的三角网格在接缝处会重复合成半透明像素，网格线会进一步把“格子感”显出来。

用旧版实际跑按压探针（90 帧，触点 (380,300)，看 1.2R 内的身体三角形面积比）：

| | 近触点面积比 平均 | 最小 | 最大 | 身体最大位移 |
|---|---|---|---|---|
| 旧版（径向推开） | 1.025 | 0.371 | **1.931** | 21.7 px |
| 现在（往内压 + 面积保持） | 0.994 | 0.962 | **1.020** | 11.8 px |

旧版近触点的三角形面积最大到 **1.93 倍**，这就是“放大局部”的直接来源。

## 2. 网上/业界通常是怎么做的

### Live2D：触摸触发动作，头发靠参数驱动的二级物理

Live2D Cubism 的物理模拟里，头发和丝带不是被手指直接推网格的：
先准备会摇摆的参数，再用「角度 X / 角度 Z / 身体旋转 X / 身体旋转 Z」等**输入参数**
驱动物理，输出到头发、丝带的摆动参数；预设里有“头发 2 段 / 3 段 / 10 段 / 20 段摆锤”。
触摸一般走 HitArea → 触发动作/表情，物理只在参数变化后跟着摇。

- 来源：[Live2D 编辑手册 · 如何设置物理模拟](https://docs.live2d.com/zh-CHS/cubism-editor-manual/physical-operation-setting/)（2024-09-19）
- 启发：摸头应该主要改变“头/身体的姿态参数”，头发用**滞后 + 摆动**去响应；
  直接往顶点上硬塞一个局部放大场，既不像 Live2D，也不像软的毛绒玩具。

### 触摸滑动毛发：沿滑动方向让毛发弯曲，并延迟恢复

快手的中国发明专利 CN113064539B《特效控制方法、装置、电子设备及存储介质》专门举了
“触摸屏幕上的毛发模型”的例子：取触摸点的纹理坐标信息和**滑动方向信息**，更新纹理贴图，
再对模型顶点做偏移控制。手指划出 S 形轨迹时，那簇毛的形态就能反映出 S 形弯曲，
而且不会立即恢复，是缓慢回弹的。

- 来源：[CN113064539B 专利 PDF（国家知识产权局）](http://patentimages.storage.googleapis.com/be/60/0f/de85bc0ef879b7/CN113064539B.pdf)，
  授权公告日 2022-07-29，专利权人北京达佳互联信息技术有限公司。

- 启发：头发对触摸的响应要有**方向**（跟着手走），并且有**延迟回弹**；
  不是把一整片毛原地撑大。我们的做法是用手指速度方向做切向拖动，发梢权重更大
  （`tipFlow`），再用发束波浪和 `hairTipLag` 做延迟。

### 软体 2D：保住面积/体积，别让局部撑爆

- Rapier 的 2D 软体把网格单元建成三角形 cell，cell 约束抵抗面积变化；
  也可以只用微粒加 shape matching，把当前形状往“最贴合的刚体静止形状”拉。
  来源：[Rapier · Soft-bodies](https://www.rapier.rs/docs/user_guides/c/soft_bodies)
- Blender 的 Maintain Volume 约束是风格化挤压/拉伸的经典做法：
  一个轴被拉长时另外两个轴自动变细，保持体积。
  来源：[Blender Manual · Maintain Volume Constraint](https://docs.blender.org/manual/en/latest/animation/constraints/transform/maintain_volume.html)

- 启发：压毛绒玩具不是“把中心点顶出来”，而是“手指带着一小块毛陷进去、
  周围跟着走、局部面积基本不变”。所以给每个三角单元加了 PBD 面积约束。

### 对“虚拟宠物摸头”的常见做法（综合）

- 触摸先把接触区的材质**沿手指方向带走**，不是以手指为中心向外吹；
- 用阻尼弹簧/摆锤/发束链做头发的**次级运动**，有频率、滞后、渐停；
- 触发表情/动作/声音（耳朵抖、眯眼、歪头），而不是用形变场本身表达情绪；
- 形变有硬上限，防止“越摸越塌”。

## 3. 这一版具体改了什么

1. **接触不再径向向外推**：
   - 按压：沿“手指 → 身体内部”的方向，用平滑衰减往里压（幅度比旧版外撑小）；
   - 拖动：接触区跟着手指的位移走；头发发梢的权重更大（`tipFlow`），像被梳过去；
   - 拖动才乘该部件的 `touchScale`，按压单独乘 `pressScale`，互不误伤。
2. **加了面积保持约束**：每个网格格子拆成两个三角形，在 PBD 里把有向面积往静止面积拉。
   接触施加后立刻再解两次面积，避免“这一帧刚撑大、下一帧再收”的一帧放大镜。
   面板里的「面积保持」可以从 0 调到 1，调回 0 就能看到局部撑大重新出现。
3. **头发拆成三件**：
   - `ahoge`：呆毛（`springCurls`，按 SVG 原顺序在下面）
   - `hair-wings`：两侧长发（`sweptWings`）
   - `hair-locks`：中分刘海（`partedLocks`）
   三件各有自己的刚度、跟随、发梢滞后和波浪相位；被摸（包括摸身体）时，头发会出现
   由根到梢的波浪，两侧比中分摆得更明显。
4. **头发触摸**：两个发件的拖动权重提到 0.82 / 0.58，并带 `tipFlow`；摸头时手指带着
   头发走，松手回弹。平时头发不摆（省掉两个大网格每帧的变形渲染），只在摸的时候动。
5. **修了 Canvas 2D 的网格错位**：外扩只用于裁剪路径，仿射矩阵仍用原始三角形映射
   （之前是一起外扩，导致源纹理被放大、接缝纹理对不上）；默认 `grow` 从 1.06 降到 1.005，
   减少半透明像素的重复合成。
6. **眼睛的旧问题没动**：眼睛仍在 `face` 这一张图里，眨眼/瞳孔移动还要继续拆。

## 4. 验证

探针与数据见 `README.md`。关键数值：

- 回弹：按压最大形变 13.5 px（新接触模型），松手 4 秒残余 0.00 px；
- 近触点面积：新版最大 1.02×（旧版 1.93×）；
- 摸身体时头发（2 秒来回滑动）：`hair-wings` 各点最大位置变化约 12.4 px，
  `hair-locks` 约 8.1 px；摸头时约 16.5 / 14.9 px（包含头的姿态带动）；
- 无头软件渲染下：静止 ≈ 5.5 ms/帧，按压 ≈ 16 ms/帧（真机数值只能作相对参考）。

## 5. 参考链接

- [Live2D 编辑手册 · 如何设置物理模拟](https://docs.live2d.com/zh-CHS/cubism-editor-manual/physical-operation-setting/)
- [CN113064539B 专利 PDF](http://patentimages.storage.googleapis.com/be/60/0f/de85bc0ef879b7/CN113064539B.pdf)
- [Rapier · Soft-bodies](https://www.rapier.rs/docs/user_guides/c/soft_bodies)
- [Blender Manual · Maintain Volume Constraint](https://docs.blender.org/manual/en/latest/animation/constraints/transform/maintain_volume.html)

---

# 第二轮（2026-12-15）：斜向网格、耳朵、尾巴、快速抚摸

用户反馈：“触碰宠物会有斜向网格”“摸头/耳朵时耳朵会下来”“添加摸尾巴的特化”“快速摸的时候宠物会主动尝试伸脖子并闭眼”。

## 6. 斜向网格不是测试问题，是 Canvas 2D 的固有毛病

### 6.1 现象与根因

静止时用 `?static=1` 整张绘制，画面完全干净；一旦某个部件进入网格变形，脸、眼睛、
头发、胸毛上就会出现淡淡的斜线（三角形边）。把同一个 `?probe=tilt&only=face`
的 `grow` 分别设为 1.0、1.005、1.02、1.04、1.25：

- `grow=1`：相邻三角形边缘的抗锯齿覆盖不足，出现亮缝；
- `grow=1.04/1.25`：细缝少了，但半透明像素被重复合成，腮红/绒毛出现重影，
  重叠带内的纹理外推对不上，网格仍然可见；
- 任何 `grow` 都无法同时避免“缝”和“重影”。

结论：**逐三角形 `clip + drawImage` 的 Canvas 2D 网格做不到无接缝**。
之前的 `grow` 调整只能让人眼好受一点，不是修复。

### 6.2 方案：WebGL2 网格

把每个部件作为一张纹理，节点位置、UV、索引上传一次，把整张三角网格一次 `drawElements`：

- 共享边只光栅化一次，不存在重叠合成；
- 不需要 `clip()`，不存在裁剪边缘抗锯齿细缝；
- 纹理上传时预乘 alpha，混合用 `ONE, ONE_MINUS_SRC_ALPHA`；
- 1.5× 超采样贴图生成 mipmap，缩小显示时不闪烁；
- 呼吸在顶点着色器做整体缩放；没有形变的部件只画一个 quad；形变部件才画网格；
- 指针圈、网格调试线、尾巴爱心放在独立 `#overlay` 2D canvas 上，不参与变形。

`lab/js/gl.js` 是渲染器；`lab/js/main.js` 优先创建它，失败或上下文丢失时克隆一个
同 id 的干净 canvas 并退回 Canvas2D。实测 `?renderer=canvas` 仍能完整运行（网格线会回来）。

### 6.3 无头环境：PRoot 拒绝了 SwiftShader 的 JIT 映射

本轮开始时，无头 Chromium 的 WebGL1/2 都在 1~3 帧后 `CONTEXT_LOST_WEBGL`、GPU abort。
队友 `gl-fixer`（zq-gpt/gpt-6.3-astra）定位到 Android PRoot 下：

- SwiftShader 为 `/memfd:swiftshader_jit` 申请 RW 私有映射，随后 `mprotect(RX)` 返回 EACCES；
- GPU 进程 abort，exit_code=6，浏览器收到 context lost；
- 所有常见 flags（--use-angle=swiftshader、--disable-gpu-watchdog、--no-sandbox 等）都无效。

修复：按 SwiftShader 上游的 Android 路径，只把该私有命名映射改成匿名映射，保留原 RW→RX
切换。`tools/swiftshader-proot.c` 是一个只拦截 `mmap64` 的 LD_PRELOAD 兼容库，
`tools/check-headless-gl.cjs` 每次启动时用 gcc 编译它，仅对 Playwright 的浏览器进程树设置。
参考：[SwiftShader · ExecutableMemory.cpp](https://github.com/google/swiftshader/blob/master/src/Reactor/ExecutableMemory.cpp)。

验收：WebGL2 连续 10.005s（236 帧）、WebGL1 10.021s（235 帧），均 `lost:false err:0`，
截图中心与 readPixels 一致；真实 App 连续 10 秒也保持 `isContextLost() === false`。
该 shim 仅适用于当前 arm64 glibc + 捆绑 Chromium + 可信本地页面，默认 `chromium.launch()` 仍然会丢上下文；
真机上直接用原生 WebGL。

## 7. 耳朵下压

- 耳朵不需要拆成两张图：`ears` 中间没有颜料，同一条网格按 `ox` 分成左右两半，
  以耳根为轴做**目标旋转**（左耳逆时针、右耳顺时针），耳尖离轴远，因此垂得更明显；
- 旋转叠在身体位移采样上，头歪/头沉时耳朵仍然跟着头；
- 触摸区域决定下压量：摸头时两耳都压；摸中一只耳朵时该侧 0.95，另一侧 0.3；
  摸尾巴时反而轻微竖起（负 fold），并伴随耳朵轻颤；
- 面板「耳朵下压」乘在 fold 上，设 0 即关闭。最大角度还受 `driveEars()` 里的 clamp 限制，
  不会转成奇怪的方向。

实测：普通按头（press，`mood.earL=0.7`）ears 最大位移约 96px；
慢速自动摸头约 61px（`earL≈0.40`）；摸左耳（`earL≈0.97, earR≈0.30`）约 150px；
松手后 4 秒残余 0.00px。

## 8. 摸尾巴的特化

### 8.1 先知道手指摸的是尾巴

`loader.js` 给每个部件额外生成一个约 220px 的 alpha 掩码 `hit`。主循环每帧从上到下
检查 `scene.items` 的可见部件，把触点反推回静止坐标后采样 alpha；最上层有颜料的部件
就是命中的部位。映射规则：

- `tail → tail`；`ears → ear-left / ear-right`；
- `ahoge / hair-* / face / eyes-* → head`；
- `limbs → paw`；`chest-ruff / haunches / body(y 低于头线) → body`。

中心没命中时再补 18px 的一圈，快速滑过发丝/毛尖边缘不会掉触。这是一个“部件级”的
命中测试，不改变物理接触本身。

### 8.2 尾巴专属反应

进入 `tail` 区域后，`mood.tail` 在按住期间逐渐累积（速度越快越高）：

- `reactions.js` 给尾巴叠一层更快的摇尾巴（幅度约为普通摆动的 3 倍）；
- 在触点 230px 范围内施加**切向旋流 + 朝手指收拢**的位移，让尾巴追着手指卷，
  其余部分由 PBD 距离/弯曲约束把形状带顺；
- `updateHeadPose` 让头向尾巴方向偏 14px、转 0.055rad，像回头看一眼；
- 耳朵轻微竖起并轻颤（对比摸头时的下压，能明显看出“这次摸的是尾巴”）；
- overlay 上生成粉/紫爱心粒子，最多 28 个；粒子大小/漂移速度按 `cam.dpr / cam.s`
  换算成固定屏幕尺寸（否则手机镜头上会小得看不见）。

面板「尾巴反应」为 0 时不会触发旋流/爱心/竖耳。实测 `?probe=tail&steps=100`：
尾巴最大位移约 20px、5 个爱心、头 y≈-2~-4px、ears fold≈-0.09。

## 9. 快速抚摸：伸脖子 + 闭眼

### 9.1 怎么判定“快速”

最初用世界单位速度阈值，但手机上镜头 `s` 只有约 0.42，桌面约 1.12；
同一个阈值在手机上会过于容易触发。改为**屏幕 CSS 像素/秒**：

- 速度优先来自 `pointermove` 事件的时间戳（不依赖帧率，也不会因为 rAF 掉帧漏掉快滑）；
- 帧间位移作为探针/掉帧时的补充；
- 停止滑动后，事件速度在 300ms 内线性衰减（手机触控事件常被合批/延迟）；
- 在头/耳上 `cssSpeed > 500` 持续约 0.1s 触发，`fastHold` 保留 0.5s，
  避免两下笔画之间闪回睁眼。

慢速 `auto` 摸头（约 40 CSS px/s）实测 `fast=0`，不会闭眼；
`fast` 探针约 1130 CSS px/s，`fast=1`。阈值和反应强度都可在代码/`?set=fastPet:...` 调。

### 9.2 伸脖子

触发时 `headPose` 的目标从“头沉 7px”改为 `ty = -27 * fastAmt`（上限 -30），
同时向手的方向多靠 5px；弹簧刚度从 150 提到最多 205。
身体网格的头部区域（`HEAD_ZONE_TOP/BOTTOM` 的平滑过渡带）被整体上提，
这段过渡刚好被胸毛领盖住，画面上就是头抬起、颈部拉长；松手后弹簧回弹。

### 9.3 闭眼与矢量母版 r7

眼睛从 `face` 里拆成 `eyes-open` 和 `eyes-closed`：

- 设计母版 r7 新增隐藏图层 `closed-eyes`：纯矢量（上挑闭眼弧、外眼角睫毛、眉形、轻眼窝阴影）；
- 默认睁眼渲染与 r6 逐像素一致（差异 0 px）；
- 运行时闭合：用 WebGL 顶点 uniform 把睁眼绕 `y=459`（跟随头部位移）纵向压到 10%，
  同时交叉淡入闭眼层（`alpha = smooth((eyes-0.64)/0.07)` 出、`smooth((eyes-0.67)/0.07)` 入）；
  Canvas2D 退路用等价的 2D 变换；这样看起来像眼皮合上，而不是两张图叠在一起淡入淡出；
- r7 仍保留旧版本 r6 在 `revisions/r6/`，没有覆盖任何旧设计；`revisions/r7/` 和根目录都保存了新母版。

## 10. 这一轮的验证

- `tools/check-headless-gl.cjs`：WebGL1/2 各 10 秒不丢上下文；
- 真实 App 10 秒 WebGL：无丢失、无 pageerror；
- 强制 `WEBGL_lose_context`：切换到新 canvas + Canvas2D，手势仍能生效（`earL` 继续响应）；
- 网格精度切换（标准 → 省电 → 标准）：能重建所有部件网格与 GPU 资源；
- 回归：`?probe=verify` 身体按压 11.8px，4 秒残余 0.00px；`?probe=dragdown` 不崩；
- 渲染：`?probe=press` 的高倍局部截图里脸/眼睛/胸毛没有三角形边，`?renderer=canvas` 可复现旧网格；
- 性能（无头 SwiftShader，三次）：idle 3.27~3.48ms/帧（sim 3.0~3.2 / draw 0.25~0.28），
  press 5.48~6.03ms/帧（sim 5.0~5.6 / draw 0.42~0.45）；这是软件渲染，仅作相对参考。

## 11. 这轮新增参考

- [SwiftShader · ExecutableMemory.cpp（Android 匿名映射路径）](https://github.com/google/swiftshader/blob/master/src/Reactor/ExecutableMemory.cpp)
- [Live2D 编辑手册 · 物理模拟设置](https://docs.live2d.com/zh-CHS/cubism-editor-manual/physical-operation-setting/)（上一轮已引用；参数驱动 + 二级运动）
- [CN113064539B 专利](http://patentimages.storage.googleapis.com/be/60/0f/de85bc0ef879b7/CN113064539B.pdf)（滑动方向驱动毛发弯曲的参考，上一轮已引用）
