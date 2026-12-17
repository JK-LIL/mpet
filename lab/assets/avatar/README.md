# Mera 工作形态素材

五个 SVG 都使用透明的 `viewBox="0 0 1280 900"`。坐标均为 Mera 原稿世界坐标。左右按画面方向命名。

| 素材 | 组 ID | 位置与用途 |
| --- | --- | --- |
| [电脑](laptop.svg) | `laptop` → `screen`, `keyboard` | 屏幕向画面左侧打开，避让左腕，机身约 `x=145–520, y=610–813`，不含地面软影。`screen-glass` 是不透明底层；只动画 `screen-light`。 |
| [打字双爪](typing-paws.svg) | `typing-paws` → `typing-left`, `typing-right` | 左腕支点 `(352,663)`，触键点 `(357,751)`；右腕支点 `(457,662)`，触键点 `(442,759)`。子组分别带 `data-pivot` 和 `data-contact`。 |
| [认真](face-serious.svg) | `face-serious` → `face-serious-left`, `face-serious-right` | 两眼基准分别为 `(253,459)`、`(475,459)`，收低上眼睑，视线向左下的电脑方向。 |
| [努力](face-effort.svg) | `face-effort` → `face-effort-left`, `face-effort-right`, `face-effort-sweat` | 两眼基准同上，收紧闭眼弧。汗珠基准为 `(533,414)`，可单独控制显隐。 |
| [期待](face-expect.svg) | `face-expect` → `face-expect-left`, `face-expect-right` | 两眼基准同上，抬眉并加强虹膜星光。每眼星光另有 `face-expect-left-sparkle` 或 `face-expect-right-sparkle`。 |

## 叠加与动画

1. 用一套工作眼层替换现有的 `eyes-open`、`eyes-closed` 和 `eyes-pout`，保留 `face` 的口鼻和腮红。工作眼层仍在刘海下面。普通头姿变换可沿用原眼睛的变换。
2. 工作时隐藏原前爪层 `limbs`，保留 `chest-ruff` 和 `haunches`；离开工作态时还原原前爪的显隐。角色上方按电脑、键面接触影、打字爪的顺序叠加，共用一套相机与呼吸变换。
3. `data-typing-motion` 绕胸毛中的腕点轻摆并沿竖直方向缩放，腕点本身不平移。左右相差半个打字周期（周期约 `974 ms`）。键盘固定，`data-typing-shadow` 固定在键面、只随抬落减弱或加深。
4. 内联 SVG 时保留各自 `<defs>` 和本地引用。表情整件切换，避免淡入时短暂叠出双重眼线。

[透明预览](work-preview.png) 为源码页面的 Chromium 实际截帧，从左至右为认真（交替中段）、努力（左抬右按）、期待（左按右抬）。

运行 `node lab/test/work-avatar.cjs [截图目录]` 可验证整周期的腕点、桌面和屏幕遮挡，以及离开工作态后的图层复原。
