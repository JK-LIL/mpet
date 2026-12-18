# Mpet · Mera

一只可以摸头、揉耳朵、逗尾巴、拉爪爪的软体小宠物。Mera 有珍珠白的毛发、狐狸耳朵、紫色眼睛和蓬松的大尾巴。

![Mera](design/hd/mera-hd.png)

## 直接体验

下载 [单文件离线版](https://github.com/JK-LIL/mpet/raw/refs/heads/main/dist/mera-lab.html)，用现代浏览器打开即可。首次加载会根据 SVG 母版生成 GPU 纹理，并显示加载进度；生成完成后即可互动。Android 宿主可选用另一个本地脚本预载四张表情图集，让静态部件和表情单件仍在运行时生成；约定与构建命令见 [实验室说明](lab/README.md#android-webview-嵌入)。

- 慢慢摸头或轻揉耳朵，观察耳朵、头发和表情的变化。
- 触碰并追着尾巴摸，Mera 会躲避，连续逗弄后会微恼。
- 轻抚前爪会害羞；上方毛茸茸的圆球和下方爪垫都能直接抓住、拉动。
- 松手后爪子会弹回，回弹中可以再次抓住并改变方向；明显拉远并持续用力才会生气。

默认自动选择 WebGL2；不支持 WebGL2 或检测到软件渲染时会使用 SVG。调参面板也可以手动切换渲染方式。

## Android 原生资源

[Android 项目](https://github.com/JK-LIL/mera-android) 的全屏角色使用 C++ 和 OpenGL ES 3。网页实验室保留可编辑的美术母版和互动参考。按[原生资源导出说明](tools/export-native-mera.md)可从这里的部件、表情和触摸掩码生成 Android 所需的无损 WebP 和模型头文件。

## 本地运行

从项目根目录启动静态服务器：

```bash
python3 -m http.server 8910 --bind 127.0.0.1
```

浏览器打开 <http://127.0.0.1:8910/lab/index.html>。

修改程序或样式后，重建单文件：

```bash
node tools/bundle-lab.mjs
```

需要 Android 预烘焙快速路径时，另外生成与页面同目录的 `gpu-atlas-prebuilt.js`。四张无损 WebP 只写入临时目录，不把副本提交进仓库：

```bash
python3 tools/export-atlas-webp.py /tmp/mera-atlas-webp
node tools/bundle-gpu-atlas.mjs /tmp/mera-atlas-webp
```

脚部交互与表情测试：

```bash
node --test tools/test-paw-reactions.mjs tools/test-paw-expression.mjs tools/test-paw-regrab.mjs
```

## 项目内容

- [lab](lab/)：互动页面、SVG 部件、WebGL2 网格渲染、物理与表情逻辑。
- [design](design/)：美术母版、生成脚本和造型历史。
- [dist](dist/)：当前单文件离线版与封存的历史版本。
- [tools](tools/)：构建、资源导出和回归验证工具。

详细构建步骤、渲染说明和验证记录见 [实验室说明](lab/README.md)。
