# Bobby Carrot 5 Remake 验证

完成任何任务前：

```bash
npm run verify
```

它会：

- 执行源码质量与测试目录结构门禁；
- 编译当前 Runtime，在隔离事务中完整执行 Original 解包、DAT 解码、Adapter、Adventure Catalog、自定义 collection 前处理与 Replay 验真；
- 通过 TypeScript project references 增量编译各 Runtime package；
- 由 `tests/run.mjs` 自动发现并分发 Node Test 与 Vitest 测试，验证 semantic schema、DAT round-trip、Original Adapter、Adventure、Engine、Editor、Web 与 Replay；
- 执行 production build，将站点组装到唯一的 `dist/`；
- 运行 build smoke，校验发布文件、DAT-free runtime、生成目录边界以及 `assets/` 与 `dist/assets/` 一致；
- 用 Chrome/Chromium 完成 production 页面与 source browser regression；
- 最后验证 SEO、性能与最终产物合同。

开发过程中的完整逻辑回归使用：

```bash
npm test
```

它运行 `unit`、`module`、`entity` 与 `integration`，不构建 production 站点，也不启动 Chromium。可按目录过滤，例如 `npm test -- module engine`。测试分类与 runner 规则见 [`tests/README.md`](../tests/README.md)。

源码质量门禁也可以单独运行：

```bash
node tools/pipeline/source-quality.mjs
```

`verify` 失败时不能把任务描述为完成。

## 冷启动验证

干净检出在安装依赖后直接执行 `npm run verify`。资产 CLI 入口先编译 Model，再加载依赖其 `dist` 入口的资产模块；CI 与本地共用该顺序。

`tests/integration/assets/asset-bootstrap.test.mjs` 在隔离临时目录中复制 Model 源码及 CLI，建立本地 workspace 链接，并分别验证 `assets prepare` 与 `assets rebuild` 从缺少 Model 编译产物的状态生成语义地图。该测试随 `npm test` 与 `npm run verify` 执行。

`tests/integration/build/dev-cold-start.test.mjs` 另行建立不含任何 workspace `dist`
和生成资产的隔离检出，执行完整 `npm run dev`，确认只 bootstrap Model、生成开发资产并同时提供
Web 首页与 `/edit`。该测试防止 CLI、资产准备和 Vite 启动之间的冷启动编排发生漂移。

修改构建、资产或验证入口时，还应在隔离的干净检出中运行 `npm ci` 和 `npm run verify`，确认完整流水线的结果独立于已有 `dist` 与 `.tsbuildinfo`。

## 离线游玩回归

`npm run verify` 的 Chromium 测试使用独立配置目录和 `--mute-audio`，音频内容
通过解码验证。离线用例使用独立站点端口，关闭游戏标签页后同时断开测试服务器
和页面网络，在同一浏览器配置内重新打开关卡。第二个测试版本由内存中的清单和
响应生成，可复现改名、增量下载、校验失败及修复。

手动复核时使用 `npm run build` 和 `npm run preview`，在同一浏览器配置中始终使用
相同的 localhost 地址和端口。

1. 用新的浏览器配置打开首页，进入第一关。检查网络记录及 Service Worker 列表，
   确认默认在线只请求当前页面、游戏和原有预取内容。
2. 在设置页下载离线资源，确认仍为在线模式。切换到离线模式，确认刷新后关闭全部
   游戏标签页，停止 Preview。
3. 重新打开 `/`、`/en`、`/explore/play/original/40-10` 和 `/adventure/play/1-1`。
   检查移动、音频、内置回放和进度保存，并验证未知路径返回 404。
4. 恢复 Preview，手动检查同版本只取版本描述。使用另一版正式构建再次检查，
   确认提示的文件数与大小，再执行更新。下载中断后验证旧版仍能启动。
5. 清除离线资源，检查恢复在线模式，原有存档、设置和编辑器草稿仍可读取。
