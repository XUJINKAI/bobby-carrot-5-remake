# 开发与构建

README 只负责项目概览。本地环境、开发、构建和部署相关命令统一维护在本文档。

## 环境

要求 Node.js 20+。

安装依赖：

```bash
npm install
```

## 本地开发

启动完整 Web：

```bash
npm run dev
```

默认地址：`http://localhost:5173`。

开发服务器由 Vite 提供源码级热更新。`web/src`、`embed/src`、`engine/src`、`editor/src`、`adventure/src`、`exchange/src`、`i18n/src` 和 `model/src` 的修改会直接参与下一次模块编译；Vue 组件支持 HMR，游戏运行时模块更新后可能触发整页刷新。开发环境中的 i18n Markdown 由 Web Vite 按需转换为 JS 模块，浏览器不编译原始 Markdown；正式构建仍先生成 `i18n/dist`。

Editor 使用同一个 Web 开发入口，可直接打开：

```text
http://localhost:5173/edit
```

如果只需要预览已有 `dist/`：

```bash
npm run preview
```

该命令使用项目自带静态服务器，不监听源码变化，也不会重新构建。预览服务器按照正式构建的 route shell 提供页面：合法路径读取对应的 `dist/<path>/index.html`，不存在的路径返回 404。

## Workspace

```text
model      纯 semantic LevelMap / IDs
exchange   Data Exchange transport / map import boundary
engine     gameplay / runtime
adventure  Campaign / Save / Adventure runtime rule
editor     authoring + share boundary
embed      third-party embed runtime
web        product SPA
tools      assets / Original DAT / original JAR validation
```

TypeScript 使用 project references。依赖顺序由 `tsc -b` 与 package dependencies 表达，不在 `tsconfig` paths 中指向兄弟包的 `dist` 声明文件。

更完整的模块职责和依赖方向见 [`architecture.md`](architecture.md)。

## 构建

```bash
npm run build
```

正式构建只生成一个发布根：

```text
dist/
```

Web 使用同一套 SPA bundle。首页 `/` 为中文，`/en` 为英文；构建使用 Vue 服务端渲染器从同一套 HomePage 组件生成两份首页正文，并直接引用首页样式。浏览器启动时把已有首页节点交给 HomePage hydration，再启动 Canvas 游戏与交互。构建期渲染入口和中间产物位于 `web/src/pages/home/prerenderHome.ts` 与 `tmp/home-prerender/`。

两版首页分别提供单语标题、描述、自引用 canonical、互相对应的 `hreflang` 和 WebSite 结构化数据，均进入 sitemap。首页内容突出在线游玩、网页游戏和免下载安装。

其他公开路径继续根据 Map / Adventure Catalog 生成包含 HTML `<head>` 和 SPA 挂载入口的 route shell；构建同时生成 `sitemap.xml`、`robots.txt` 与 `404.html`。

Vercel 对 `/app/` 下带内容哈希的 JavaScript、CSS 与字体资源发送一年期 immutable 缓存头；HTML route shell 与路径稳定的 `/assets/` 内容继续按部署平台的更新策略获取。构建门禁会检查 Web 入口 chunk 不超过 500 kB。

首页预渲染完成后，`tools/pipeline/offline.mjs` 按正式 discovery、Web 构建产物和
SEO 路由生成 `dist/offline/manifest.json`。每项记录站点内路径、响应类型、原始字节数
与 SHA-256。两个首页保留最终 HTML，其余已发布路径（含历史路径）共享 Vite 生成的
`offline/shell.html`。清单中的版本取自资源与路由内容，`offline/version.json`
单独记录版本、构建时间和清单全文的 SHA-256。

以下目录均为生成物，不提交 Git：

```text
node_modules/
dist/
model/dist/
exchange/dist/
adventure/dist/
engine/dist/
editor/dist/
embed/dist/
tmp/assets/
assets/maps/
assets/adventure/
assets/art/hd/
assets/art/robo2/
assets/audio/midi/
tmp/
```

## 部署

正式站点为 `https://bc5r.xujinkai.net`。

部署服务器应优先提供实际静态文件。对于无扩展名的页面路径，例如 `/explore/play/original/1-1`，应定位到对应的 `/explore/play/original/1-1/index.html`；对应 route shell 不存在时返回真正的 404。

Vercel 的规则维护在根目录 `vercel.json`。其他静态服务器应采用等价语义，不应把任意未知路径统一 fallback 到根 `/index.html`。

## 机关与 Editor 调试

Engine 机关调试统一通过 Editor Play Test。打开 Catalog 地图时使用 Editor fragment：

```text
/edit#map=<collection>/<map-id>
```

例如：

```text
/edit#map=original/1-1
```

也可以通过 Data Exchange 导入测试地图。

新增或修改机制的完整流程见 [`workflows/add-mechanic.md`](workflows/add-mechanic.md)。

## 原版差分验证

需要确认 Bobby Carrot 5 原版行为时，可将语义地图 patch 回原版 JAR：

```bash
node tools/cli.mjs original patch \
  --in custom-maps/original-patch \
  --out tmp/original-patch
```

工具以输入目录内 JSON 文件名匹配 Campaign public ID，根据 Catalog provenance 找到所属原始 JAR、DAT 与 record slot；同一 JAR 的多个目标会合并输出，并在输出后重新读取目标 DAT record，确认内容与反向 Adapter 的输出一致。

命令默认 patch `original/official/` 普通版。需要高清验证包时运行
`npm run patch -- --hd`，输出 JAR 文件名以 `-hd.jar` 结尾。

详细流程见 [`workflows/validate-original.md`](workflows/validate-original.md)。

## 完成前验证

```bash
npm run verify
```

完整验证内容见 [`verification.md`](verification.md)。任何任务在 verify 失败时都不能视为完成。
