# pptxgen.bundle.js 出处

- 包：**PptxGenJS 3.12.0**（MIT）
- 来源：`https://cdn.jsdelivr.net/npm/pptxgenjs@3.12.0/dist/pptxgen.bundle.js`
- 取得日期：2026-12-10
- 字节数：477,529
- SHA-256：`CD078CA9E91C6F9E061EE0A3C310D6FF157C3A71B1DEA7F40FD53818017266FF`

## 为什么放在仓内

课堂页 `index.html` 原本从 `cdn.jsdelivr.net` 加载它，只用于「导出 PPT」。
中国大陆访问 jsdelivr 不稳定，而且外部 CDN 留在 CSP 的 `script-src` 里，
等于课堂还挂着一个不受本仓控制的脚本来源。改为同源 `vendor/` 后：

- `script-src` 收回 `'self'`；
- 断网/被墙时仍由 `onerror` 降级（按钮提示不可用，页面照常可用）。

## 规矩

- **不要**在页面里改回 CDN 地址；`verify:classroom-copy` 会拦。
- 升级版本时同时更新本文件的版本、字节数与 sha256。
- 这个文件不进 `dist/`，除非 `.tools/copy-assets.js` 的 `CLASSROOM_FILES` 白名单显式列出。
