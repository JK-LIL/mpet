# Mera 工作形态素材

五个 SVG 都使用透明的 `viewBox="0 0 1280 900"`。坐标均为 Mera 原稿世界坐标。左右按画面方向命名。

| 素材 | 组 ID | 位置与用途 |
| --- | --- | --- |
| [电脑](laptop.svg) | `laptop` → `screen`, `keyboard` | 透视侧放，机身约 `x=169–519, y=590–813`。底部软影随电脑。`screen` 含屏框和深色玻璃，`keyboard` 含键帽和触控板。 |
| [打字双爪](typing-paws.svg) | `typing-paws` → `typing-left`, `typing-right` | 左腕支点 `(285,695)`，触键点 `(329,752)`。右腕支点 `(448,694)`，触键点 `(429,761)`。子组分别带 `data-pivot` 和 `data-contact`。 |
| [认真](face-serious.svg) | `face-serious` → `face-serious-left`, `face-serious-right` | 两眼基准分别为 `(253,459)`、`(475,459)`，收低上眼睑，视线向左下的电脑方向。 |
| [努力](face-effort.svg) | `face-effort` → `face-effort-left`, `face-effort-right`, `face-effort-sweat` | 两眼基准同上，收紧闭眼弧。汗珠基准为 `(533,414)`，可单独控制显隐。 |
| [期待](face-expect.svg) | `face-expect` → `face-expect-left`, `face-expect-right` | 两眼基准同上，抬眉并加强虹膜星光。每眼星光另有 `face-expect-left-sparkle` 或 `face-expect-right-sparkle`。 |

## 叠加与动画

1. 用一套工作眼层替换现有的 `eyes-open`、`eyes-closed` 和 `eyes-pout`，保留 `face` 的口鼻和腮红。工作眼层仍在刘海下面。普通头姿变换可沿用原眼睛的变换。
2. 原角色画完后叠加电脑，最后叠加打字爪。保留 `limbs`，其毛口衔接手腕，外侧一点原脚轮廓仍可见。电脑和打字爪共用世界相机与呼吸变换。
3. 左右打字爪分别绕腕部支点轻摆。可从抬高 `5–8` 世界单位、按下 `1–2` 世界单位开始调试，左右错开节拍。`typing-paws` 的两组里各有小块键面接触影。
4. 内联 SVG 时保留各自 `<defs>` 和本地引用。整件作纹理时，两个打字组可分别栅格化，保留同一裁切坐标系和支点。表情建议整件切换，淡入窗较长会让开闭眼轮廓短暂重叠。

[透明预览](work-preview.png) 从左至右是认真、努力和期待。预览使用 CairoSVG 与 Pillow 按上述层序合成。
