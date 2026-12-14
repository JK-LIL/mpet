# Mera · HD 设定稿版本记录

> 约定：**不再原地覆盖**。每一版都放进 `revisions/rN/`，`design/hd/` 根目录只放「当前采用版本」的副本。
> 修改前先复制出新的 revision 目录，旧 revision 只读。

| 版本 | 日期 | 状态 | 说明 |
|---|---|---|---|
| r1 | 2026-12-14 | ✅ 当前采用 | 首版高细节重绘（gpt-6.3-astra）。1920×1350，11 个命名图层；眼睑 / 虹膜 / 口鼻、分层毛发、脚趾、肉垫特写、蜷睡小图。 |
| r2 | 2026-12-14 | ❌ 否决（仅存档） | 短绒实验：加入细颗粒、分叉短毛、断续绒边。结果噪点多、砂纸感重，比 r1 差；并且错误地覆盖了 r1。保留在 `revisions/r2/` 作记录，不应作为当前稿使用。 |

## r1 恢复记录（2026-12-14）

r2 覆盖了 r1，且当时没有备份。恢复方式：

- **r1 PNG**：来自会话里保存的图片副本（sha256 `642042d0…`）
- **r1 生成脚本**：从队友会话日志
  （`/root/.dsh/sessions/--root-work-mpet--/52673c83-…/session.v4.jsonl.zstd`）
  逐条重放 write / append / edit 工具调用重建；字节数与原来一致（28,569 bytes）
- 用重建脚本重新生成 `mera-hd.svg`（309,976 bytes，sha256 `e58c4e21…`）；
  用无头浏览器重新截图，截图 sha256 与 r1 PNG 完全一致（`642042d0…`），确认恢复无损

## 当前文件

- `design/hd/mera-hd.svg` —— 当前采用（与 `revisions/r1/mera-hd.svg` 相同）
- `design/hd/mera-hd.png` —— 当前预览
- `design/hd/build-mera-hd.mjs` —— 当前生成脚本
- `design/hd/revisions/r1/`、`design/hd/revisions/r2/` —— 历史版本
