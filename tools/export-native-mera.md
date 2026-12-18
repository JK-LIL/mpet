# Mera Android 原生资源导出

在 Mera 仓库根目录执行以下命令，将参数指向 Android app 的 `src/main` 目录。也可指定空的临时目录，独立核对生成结果。

```sh
python3 tools/export-native-mera.py /root/work/mera-app/android/src/android/app/src/main
```

需要 Python 3.8 以上、libpng 1.6、libwebp、Node.js，以及 [现有 Chromium 启动工具](check-headless-gl.cjs)所需的 Playwright、Chromium 和 GCC。本次导出使用 libwebp 1.3.2。若更新 Chromium 或 libwebp，先在临时目录重跑并比较输出。

命令生成两组文件。

- `assets/mera/native/` 下的 15 张无损 WebP 包含 10 张静态部件、4 张表情图集页，以及 1 张独立腮红纹理。腮红纹理由 Chromium 调用 [网页的原绘制函数](../lab/js/paw-expression.js)，342×114 的双槽纹理按热红、暖红顺序排列。编码后回读每张纹理，核对尺寸、每个 alpha 字节和所有非全透明像素的 RGB。编码器可能归一化完全透明像素的 RGB，预乘后仍为零。
- `cpp/mera/model_generated.hpp` 是可直接包含的 C++17 头文件。`mera::model::bounds` 对应源 SVG 的 15 层，也用于掩码采样。`layers` 的静态纹理使用带留边的渲染 bounds，五个表情层由 `faceFrames` 和 `eyeFrames` 绘制。帧的 `bounds` 使用世界坐标，`rect` 使用原始纹理像素坐标，`texture` 索引 `textures`。`eyeFrames` 按 `drop`、`closure`、`face` 展平，`face` 变化最快。腮红帧单列在 `blushFrames`。`hit(part, x, y)` 在未变形世界坐标中查询与 JS 相同的最近邻掩码，默认阈值 `25` 对应 JS 的 `alpha > 24`，阈值 `32` 用于实心区域采样。变形反查与爪形几何限制由调用方处理。

源数据来自 [部件清单](../lab/assets/parts/parts.json)、[命中掩码](../lab/assets/parts/hit.json)、[静态纹理清单](../lab/assets/gpu/manifest.json)和[表情图集清单](../lab/assets/expression/atlas.json)。若修改母版或表情，先用对应的既有导出工具更新这些源数据，再执行原生导出。所有编码与校验通过后，工具才逐文件替换目标目录里的生成物。
