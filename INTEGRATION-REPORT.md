# 整合报告：system-model-viewer-merged-v11-20261207

状态：**整合候选，未部署**。未修改 Nginx、未变更容器、未推送 GitHub。

## 1. 整合来源

| 来源 | 角色 | 纳入内容 |
| --- | --- | --- |
| `system-model-viewer-rf20-merged-fix2-20261207` | 运行基座 | `src/react/*`、`src/model.ts`、`src/view.ts`、`src/runtime.ts`、`src/server.ts`、`src/upload.ts`、`model/system.json`、`model/login-system.json`、`nginx.conf`、rf20 测试与证据脚本 |
| `system-model-viewer-github-20261207` (`95c2110`) | 基线 / CLI 层 | `bin/`、`src/cli/`、`src/project/`、`test/cli/`、`examples/`、CLI 的 `package.json` 元数据、`LICENSE`、`AGENTS.md` |
| `system-model-viewer-query-20261207` | 查询功能 | `src/query.ts`、`src/react/query-panel.tsx`、查询单测与真实浏览器验收脚本 |

基线分支的旧行为没有被整体回退：rf20 的上传、会话持久化、全量展开拖拽优化、
避障路由、链路条与默认模型全部保留；CLI 和查询只增加入口。

## 2. 共享文件冲突与取舍

| 文件 | 冲突 | 取舍 |
| --- | --- | --- |
| `package.json` | rf20 的 `private/browser/perf/start:viewer` 与 CLI 的 `bin/files/engines/repository/test:cli/prepack` | 采用 CLI 的发布元数据与 `bin`；合并两套脚本；保留 rf20 的 `playwright-core` devDependency；`files` 增加 `model/`、`nginx.conf`、`public/style.css`、`public/react.css`，使 tarball 自带完整运行时。`start` 指向 CLI `serve`，`start:viewer` 保留 rf20 服务入口。 |
| `src/server.ts` | rf20 的上传/静态服务与 CLI 的 `src/cli/serve.ts` | 两套服务并存：`src/server.ts` 继续服务 rf20 运行时（`start:viewer`）；CLI 使用独立的 `createReadOnlyServer`，支持 HEAD、`405 + Allow: GET, HEAD`、固定静态白名单和 traversal 预拒绝。 |
| `src/model.ts` | rf20 增加 flow/chains 严格校验、重复 flow ID 拒绝、容器路径校验；CLI 依赖 `parseModel` 解析两种模型 | 保留 rf20 校验。CLI 的重复链断言改为匹配 `Duplicate chain ID`（rf20 文案从 `Duplicate flow chain ID` 收敛）。查询原“重复 flow ID 可分别定位”测试改为验证合并契约会拒绝重复 ID；查询内部 key 仍按 connection/target 保持唯一。 |
| `src/project/convert.ts` | CLI 把角色/实体/流程等投影成 `domain:*` 容器；rf20 要求每个含子模块的容器必须存在内部→外部真实 flow | 将业务模型的分类目录投影为根级叶子模块。分类是 taxonomy，不是运行时边界；不为满足容器规则伪造边界流。CLI 的 dataFlow/integration 边和稳定 ID 保持不变。 |
| `src/view.ts` | rf20 的 `flow`/`geometry` 与查询需要的 connection/target 索引 | 同时保留：`SceneRoute` 新增 `connectionIndex`、`targetIndexes`；rf20 的 `flow`、`geometry:false` 快路径不变。 |
| `src/react/types.ts` | rf20 的 rich edge/node data 与查询高亮字段 | 合并：模块节点增加 `highlighted`；边增加 `queryHighlighted`、`connectionIndex`、`targetIndex`。 |
| `src/react/mapping.ts` | rf20 的避障、标签偏移、Handle 侧别、链路/模块高亮与查询的 `QueryHighlight` | `makeNodes` 增加第 4 个可选 query 参数；`makeEdges` 增加第 8 个可选 query 参数。查询高亮与 rf20 的链路/模块高亮取并集；查询激活时非命中边淡化。rf20 的几何缓存、标签偏移和边界锚点未改。 |
| `src/react/nodes.tsx` | rf20 的上下左右 Handle、depth/parentId 与查询的 `query-highlighted` | 合并，仅增加 class 和 `data-query-highlight`。 |
| `src/react/App.tsx` | rf20 的大体积上传/拖拽/链路条逻辑与查询面板 | 查询 UI 插入链路条之后、画布之前；打开查询自动收起检查面板，保证 1440×900 下画布仍有 382px 高；普通选择、Esc、画布点击都会清除查询高亮；rf20 的拖拽、上传、轮询、链路聚焦逻辑不动。 |
| `public/style.css` | rf20 的链路条/响应式布局与查询样式 | 追加查询样式，不改 rf20 的链路条高度、贴边和窄屏规则。查询面板桌面 `max-height:30vh`，375px 下取消内部限高并使用页面纵向滚动。 |
| `public/react.css` | rf20 的 Handle/edge 样式与查询橙色高亮 | 追加 `.module-node.query-highlighted`、`.flow-edge.flow-edge-highlighted`，不改原有边界 Handle 和 edge 样式。 |
| `scripts/build.mjs` | CLI 需要 `dist/cli.js`，rf20 只构建 viewer | 采用 CLI 双 bundle：`src/cli/index.ts → dist/cli.js`，`src/react/main.tsx → dist/public/app.js`；`dist/public/style.css` 仍由 viewer + xyflow + react.css 拼接。 |
| `test/query.test.ts` | 查询旧测试假设重复 flow ID 合法、嵌套容器可以无 flow | 改为合并契约：重复 flow ID 必须失败；嵌套祖先测试补上真实内部→外部 flow 和绑定端口；新增“同一数据多次流动时 key 仍按 connection 区分”。 |
| `README.md` / `docs/code-model-map.md` | CLI、rf20、查询各有一份说明 | 合并为一份：CLI 边界、投影限制、上传/持久化/性能/链路条、双向查询、构建测试和已知限制。 |

## 3. 六个运行时文件

`runtime/` 由 `npm run runtime:prepare` 从最终构建产物生成，`npm run runtime:verify`
逐项检查特性标记、模型规模和 SHA256。11/11 项通过。

| 文件 | SHA256 | 保留的 rf20 特性 |
| --- | --- | --- |
| `runtime/app.js` | `5e466c9cf411e64cc8d67d3c7e77b70f2eaacfa277d5b766ca6c1e7eaf873200` | 上传入口、三种 sessionStorage 持久化键、全量展开、拖拽 rAF 合帧、链路条、查询面板 |
| `runtime/index.html` | `423774751de38ec4e04c892ac832e09d2d8aea2f9c59709ddb4bd9927493da97` | `/style.css` + `/app.js` 模块入口 |
| `runtime/style.css` | `26e42f524e17e16a2d6d0d47e1265b7c124280a66c3c1cb516720b640341ba41` | 链路条有界高度、查询文档流布局、xyflow 样式 |
| `runtime/react.css` | `5bee41e6226893dc183234f28c59590297bcc45a23887f92e404252ba5d3a3ee` | 四向边界 Handle、查询高亮、边标签背景 |
| `runtime/model/system.json` | `b204155c428a90a94729bbe39358ed3bc7d644a2c209ff763aea3b14896e7e0b` | 74 模块 / 65 数据 / 85 连接 / 78 连通链 |
| `runtime/nginx.conf` | `aaeecce79dcbbfe42a4b5db85b76da75749c21eee7a9cbbffd816382ab429ff4` | 仅 GET、`/model` no-store、未知路径 404 |

默认模型哈希与 rf20 冻结值一致，未替换模型。

## 4. 测试与浏览器结果

### 单元 / 服务 / CLI / 查询

```text
npm test
tests 138
pass 137
fail 0
skipped 1   # 官方模型负例，需 SMV_OFFICIAL_MODEL / SMV_OFFICIAL_ROOT
```

覆盖 viewer、上传解析、路由/几何、链路、CLI validate/serve、npm pack 解包运行、
查询双向匹配、祖先展开和未连接 crossApplication。

### 真实 Chromium

浏览器：Chromium 157.0.8103.38（环境安装的 Google Chrome）。

- `npm run browser`：1440×900 + 375×667；上传 new-ems / old-ems / 默认模型，
  非法上传保留旧画布；拖拽高亮关联边；11 条边、0 标签重叠；只读请求边界；
  窄屏无横向溢出。
- `npm run browser:flows`：21 个模块、51 条边；0 碰撞、0 端点侵入、
  0 标签碰撞、0 父子标签重叠、0 Handle 侧别违规；两条链路步骤聚焦均可见。
- `npm run browser:query`：业务模型投影命中 1 条 flow，高亮 1 条边和 2 个端模块；
  数据流→模块显示 `OrderController → OrderService.pay`；点击终点高亮 1 个模块；
  `customers` 显示未连接提示且 0 条边；原始 `examples/system.json` 查询正常；
  1440×900 面板/画布/链路 caption 无重叠且画布高 382px；375×667 `docW=360 ≤ 375`；
  仅 GET，console/page exception 为 0。
- `npm run browser:persistence`：展开 7 个模块、拖动 `trip-service`、缩放后刷新；
  viewport transform 逐字一致，`module:trip-service` offset 保留，节点屏幕坐标
  刷新前后完全一致。
- `npm run perf`：默认登录模型全量展开后拖拽；顶层 pointer p75/p95 24/24ms，
  dispatch p75/p95 11.3/16.5ms，帧 p50/p95 16.7/50.0ms，拖拽期无 >200ms
  long task（最大 62ms）。展开瞬间记录到 1 次约 209ms long task（一次性布局）。

### serve / validate / pack

- `validate examples/system.json`：0 issue，exit 0。
- `validate examples/business-model.json --root examples`：0 error，1 条已知
  `CROSS_APPLICATION_UNCONNECTED` warning，exit 0。
- `validate model/system.json`：0 issue，exit 0。
- `serve examples/system.json --port 0`：`/`、`/app.js`、`/style.css`、`/model`
  均 200；`/model` 为 `no-store`；POST 为 405 + `Allow: GET, HEAD`；
  traversal 与未知路径 404。
- `npm pack`：17 个文件，572.4 kB tarball，3.3 MB 解包；包含 `dist/cli.js`、
  `dist/public`、`model/`、`nginx.conf`；解包后 `--help` 与 validate 可运行。

## 5. 证据索引

`evidence/integration-20261207/`：

- `npm-test.log`、`cli-smoke.log`、`serve-smoke.log`
- `browser.log` + `native/` 截图
- `browser-flows.log` + `flows/flow-browser-results.json` 与截图
- `query-browser.log` + `query/query-browser-summary.json` 与 5 张截图
- `persistence-browser.log` + `persistence/persistence-summary.json` 与前后截图
- `perf.log` + `perf/perf-candidate.json` 与展开截图
- `npm-pack.log`、`npm-pack-contents.txt`、`npm-pack-run.log`
- `runtime-verify.log`、`runtime-verification.json`、`model-stats.json`

## 6. 已知限制

- rf20 拒绝重复 flow ID；查询结果仍以 connection/target 为内部 key，但重复 ID
  在合并契约下是模型错误。
- 业务模型分类目录被扁平化；画布不再显示 `domain:*` 分类容器。这是为保留
  rf20 的容器边界语义而不伪造流向的取舍。
- 查询中间路径遇到分叉、环或多义入口即停止，不推测执行顺序。
- 没有 dataFlow 的 crossApplication 不生成边，只显示未连接提示。
- 375×667 下查询结果依赖页面纵向滚动；面板与画布/链路条不重叠。
- 全量展开本身仍有一次约 209ms 的主线程布局；拖拽期间无 >200ms long task。
- 历史 `browser:edge-repair` 的基线失败保留，不作为本次发布门槛。
