# 默认模型：代码到模型映射

事实来源是当前仓库代码，人工读取函数、类型、调用和字段消费后整理；不是从需求、目标架构或文件目录推导。范围是本地只读查看器的主要处理路径。模型不是执行引擎，连线表达值的传递/读取，不能用它推断时间顺序或所有分支同时执行。

## 默认站点模型：项目自身（system-model-viewer）

`site/model.json` 现在描述 `system-model-viewer` 自身，而不是 EMS 业务示例。
模型为 `AuthoredModel`：40 个模块、43 条显式连接、10 条链；根名称为
“系统模型查看器”。分层为界面层、命令行层、交付层、数据资产、外部依赖与
跨应用边界、运行时与布局。旧示例保留在
`examples/models/trip-cash-advance.json`，`model/system.json` 继续作为本地
CLI 固定测试模型。

模型中的主要可追踪链路与代码对应关系：

| 链 | 代码事实 |
| --- | --- |
| 模型到高亮链 | `src/model.ts:155 parseModel` → `src/view.ts:280 deriveScene` → `src/react/mapping.ts:635 makeNodes` / `src/react/mapping.ts:1375 makeEdges` → `src/query.ts:121 buildFlowCatalog` → `src/react/App.tsx:858 locateFlow` / `src/react/App.tsx:892 locateModule` 写入临时高亮 |
| 静态发布首屏链 | `src/cli/build.ts:67 runBuild` 写 `index.html/app.js/style.css/model-embedded.js`，`.github/workflows/pages.yml` 用 `upload-pages-artifact` 与 `deploy-pages` 发布 |
| 发布容器链 | `package.json` 的 `files`/`prepack` → `npm pack` tgz → GitHub Release 资产 → `nginx.conf` 只读托管 runtime 六件套 |
| 上传与本地模式链 | `src/upload.ts:55 readModelFile` → `src/react/App.tsx:1786 handleModelFile`；成功后 `modelSource=local`，工具栏显示“恢复默认模型”，`status` 经 `viewer-toast` 显示 |
| 拖拽路由链 | `src/react/App.tsx:1478 onNodeDragStart/onNodeDragStop` 累积 offset，`src/react/drag-routing.ts buildDragEdges` 每帧平移受影响边，松手后分片 settle |
| 字段追踪链 | `src/cli/trace-command.ts:479 traceModel`：加载模型、构建 `buildFlowCatalog`、按最高分层匹配 incoming field、递归 provider，并经 `ports[].bind` 映射容器入口/出口 |
| 链路条高亮链 | `src/react/App.tsx:1127 activateChain` / `src/react/App.tsx:1170 focusFlowStep` 聚焦产生方与接收方，`activeChainId` 传给 `makeEdges` |
| 只读服务链 | `src/cli/serve.ts:76 createReadOnlyServer` 固定 `GET`/`HEAD` 白名单与 `/model` no-store；`src/app.ts:15 createRefreshLoop` 在浏览器轮询并复用 `parseModel` |
| CLI 查询链 | `src/cli/query-command.ts` 的 `queryModule`/`queryFlow` 共用 `src/model.ts` 索引与 `src/query.ts` 目录；未知或多义选择器 exit 1 |
| React Flow 渲染依赖链 | `@xyflow/react` 提供 `ReactFlow`/`Handle`/`BaseEdge`/`EdgeText`/`Viewport`；`src/react/nodes.tsx`、`src/react/edges.tsx` 只消费这些官方能力 |

跨应用边界在 `AuthoredModel` 中用外部模块加显式 `connections` 表达：React
Flow、只读 Nginx、浏览器、GitHub Actions 都有真实入/出边，不存在只有
`crossApplication` 条目而没有 `dataFlow` 的悬空边。模型没有把文件目录当成
模块；模块是运行边界。SAST/性能细节、具体函数内部循环、DOM 测量和
`sessionStorage` 的序列化格式没有逐项建模，保留为表示限制。

## 整合层：CLI 与查询（2026-12-07）

`src/cli/index.ts` 解析 `serve`/`validate` 参数，`src/cli/serve.ts` 以固定
静态白名单和 `GET`/`HEAD` 边界提供 `public/index.html`、`dist/public` 与
`/model`。业务模型由 `src/project/business-model.ts` 校验后交给
`src/project/convert.ts` 确定性投影；投影不在运行时写文件。rf20 的容器语义
要求每个含子模块的容器都有内部到外部的真实 flow，因此业务模型的分类目录
投影为根级叶子模块，不伪造边界流。

`src/query.ts` 从当前 `AuthoredModel` 的 `connections`、模块包含关系和
`ModelIndex` 生成只读 flow 目录，不建立第二套图或持久化索引。
`buildFlowCatalog` 为每个显式 connection target 生成稳定内部 key；
`flowModules` 沿同一数据身份且前后端唯一匹配的 connection 扩展有序模块路径，
分叉、环或多义入口停止扩展。`queryFlowsByModel` 对模块 ID/名称和数据
ID/名称/路径做 NFKC 归一化、大小写不敏感的部分匹配；没有 dataFlow 的
`crossApplication` 数据返回 `unconnected-data`。`queryFlowRecords` 同时检索
flow ID、链名、数据身份、端点与 trigger/postcondition。

UI 位于 `src/react/query-panel.tsx`，面板是 toolbar/链路条与 canvas 之间的
普通文档流节点。打开查询时检查面板自动收起，避免压缩画布。点击 flow 时
`revealModules` 只展开目标祖先；`cameraBoxForFlow` 复用 `deriveScene` 的模块框
和 `RouteGeometry.edges` 取景。高亮只是传给 `makeNodes`/`makeEdges` 的临时
`QueryHighlight`，不写入模型或 sessionStorage。`SceneRoute.connectionIndex` 与
`targetIndexes` 把查询结果映射回既有 React Flow 边。

验证入口为 `npm run browser:query` 与 `npm run runtime:verify`；前者覆盖业务
模型投影、原始 `examples/system.json`、双向点击、空结果/未连接
crossApplication、1440×900 与 375×667，后者检查六个运行时文件中的上传、
持久化、拖拽性能、链路条与查询标记。

## 原生 React Flow 迁移（2026-12-05）

生产入口改为 `src/react/main.tsx` → `src/react/App.tsx`。React Flow 独占视口
平移/缩放、节点渲染和边缘渲染：`makeNodes` 只生成模块节点，
`nodes.tsx` 在模块 DOM 内渲染真实 source/target `Handle`。`makeEdges` 用官方
`BaseEdge`/`EdgeText` 组合的自定义 Edge，数据名称通过 `label`+`labelShowBg`
直接标在模块间连线上。`mapping.ts` 按每条边两端节点矩形选择 Handle 侧：纵向
堆叠用 bottom→top / top→bottom，横向关系保持 left→right / right→left；Handle id
包含 side，同一 endpoint 可按方向拥有不同 Handle。`edge-routing.ts` 默认生成
避障贝塞尔曲线，按模块矩形采样候选控制点，失败时退化为确定性圆角绕行；
`?edge=straight|smoothstep` 或工具栏仍可对比其它路径，并连接官方 `ArrowClosed`
marker。Edge 生成只依赖
route 与 source/target Handle，不依赖 label；`?labels=hidden|empty` 或“隐藏名称”
只省略 `EdgeText`，不会过滤 Edge、改变端点或断线。`src/react/label-layout.ts`
在渲染后对官方 EdgeText 做屏幕空间避让，避免标签互相覆盖、压住子模块内容或
Handle；候选偏移包含 1px 级细位移与沿边法线细步进，短边标签可以落在两个
子模块之间的窄缝里，而不是被推到容器边缘。拖拽更新 node position 后 Edge
在松手后由分块 settle 切回精确路由，EdgeText 再统一避让一次。标签避让由
`createLabelLayoutJob` 按 12 ms 时间片推进（初始化、测量、放置、应用、统计
逐项分帧），拖动/收敛期间不启动，空闲后收敛一次；单次同步调用保持在
一个 vsync 内。标签位置写在 `.flow-edge-label-anchor` 的 `translate` 上，
`EdgeText` 本身固定在局部原点，避免每帧触发 `getBBox`。

拖拽中不再对全部 Edge 调用 `makeEdges`。`App.tsx:onNodeDragStart` 用
`descendantModuleIds` 求出移动子树，只收集端点命中该子树的 affected Edge，
并用 `captureEdgeGeometry` 从现有 SVG path 采样一次基础几何；
`flushDragPositions` 每帧调用 `drag-routing.ts:buildDragEdges`。后者逐条更新
affected Edge：移动端端点平移，固定端保持原锚点，
候选折线经过 `collisionCount` 与端点侵入检查后才使用；若没有无碰撞候选，
则选碰撞最少的候选以保证端点跟随 Handle，精确路由留到松手后的 settle。
未受影响 Edge 对象保持原引用，`DataFlowEdge` 经
`memo` 跳过重渲染。本次优化后的可见性图/碰撞热路径仍在
`edge-routing.ts`：`visibilityGraph` 用二分索引与 `Uint8Array` 标记 blocked
点，`connect` 用合并区间判断横纵线段，`shortestOrthogonalPath` 用稳定最小堆
替代每轮 `sort+shift`。

松手后 `startSettle` 先按时间片换回精确节点，再把 Edge 替换为
`makeEdges` 的精确结果：每批从 4 条 Edge / 2 个节点起步，按实际帧间隔
自适应放大到 8 条 / 3 个节点，遇到一次昂贵路由就回落到 1 条，保证单个
长任务远低于 200 ms。全部批次完成后才触发一次标签布局并恢复最终
highlight/dim 类。settle 结果以 sticky 数组继续渲染，下一次拖动直接复用
已路由的 Edge，避免二次拖动起点全量重路由。模块与子模块节点保持可拖拽；
拖动期间 affected Edge 高亮、其余淡化，链路/查询高亮类保留。旧
`endpoint-overlay`、`__route_anchor__` 与逐段自绘 route path 不再进入生产路径；
`src/render.ts`、`src/routing.ts` 的几何计算仅保留为语义/回归对照。

## 登录示例与可追踪链路（2026-12-06）

`model/login-system.json` 是在同一套模块/端口/连接 schema 上增加显式流向
语义的登录模型：21 个模块、17 条路由、17 个 flow、全部展开后 51 条 Edge、
101 个 Handle。`connections[].flow` 记录
`id/kind/direction/producer/consumer/payload/trigger|postcondition`；
根级 `chains[]` 声明 `cookie-session`（9 段）与账号密码登录（12 段）。
`src/model.ts` 的 `parseModel` 校验：

- `payload` 必须等于连接的 `data`，`producer` 必须位于 source 边界内，
  `consumer` 必须位于某个 target 边界内；
- 同一 chain 中每个 step 的 `producer` 必须等于上一 step 的 `consumer`，
  否则 chain 标记为 `connected=false` 并返回带路径的模型错误；
- chain 声明、flow id、step 归属必须唯一且已声明；名称文本不参与任何判定，
  因此名称为空、隐藏或缺失不会删边或断链。
- 任何含内部模块（`children` 非空，根模块除外）的模型，必须至少有一条连接
  从该内部子模块/后代流出到该父模块子树之外的外部消费者；只有外部→内部、
  内部→内部或父容器对父容器的连接不满足该约束，`parseModel` 返回
  `Model with internal modules must declare at least one flow from an internal descendant to an external consumer`。
- 路径级身份校验：容器边界边必须由绑定到同一端口的内部门提供同一 `dataId`；
  没有内部生产者时返回 `... without an internal producer of the same data identity`，
  内部门数据不同时返回 `External flow ... does not match internal source data ...`。
  `chains[].data` 可选声明单一数据身份，声明后该链每个 step 的 `connection.data`
  必须完全一致，否则返回 `Flow chain ... changes data identity ...`。

跨层级连接仍走既有 binding/port 解析：父子边界通过显式绑定路径展开为真实
source/target Handle，内部子模块 → 内部交换流 → 外部交互流在展开后是同一条
连续 Edge 链，而不是父容器上的粗粒度替代线。模型视图映射见
`src/react/mapping.ts`；`flowChains` 由 `parseModel` 计算后进入模型索引，
UI 只读取该索引，不自行猜测连通性。

默认模型把 AuthoredModel 的包装/解包声明为一条稳定链路
`authored-model-pipeline`：`schema-check → parse-return`、
`parse-return → commit-model`、`commit-model → view-pipeline/svg-render`
三段都使用同一 `dataId=authored-model`，`chains[].data` 也声明为
`authored-model`。ParseModelResult 包装信封另列为 `parse-result-envelope`
链（`parse-return.result → refresh-loop.parse-result`），与载荷链并行但数据
身份独立。三个载荷连接各自保留稳定的 `flow.id`，`chains[].id` 在所有细化
层级不变，producer/consumer 连续，`connected=true`。名称仍只作为 Edge label，
空/隐藏名称不会删除任何一段。

`src/react/App.tsx` 增加“流向图例”和“可追踪链路”：选择链路后只高亮该链
Edge，其余淡化，并列出每段的类别、方向、产生方、接收方、载荷与触发/结果；
点击步骤把视口聚焦到该段的产生方/接收方。窄屏默认收起步骤并横向滚动。
为避免遮挡，选中链路时隐藏 MiniMap。

路由侧两处根因修复位于 `src/react/edge-routing.ts`：`anchorBlocked` 以
6px 余量检测 Handle 是否擦入兄弟节点，若擦入则先翻转 Handle 侧再规划曲线；
`obstaclesForEdge` 只排除端点祖先容器，兄弟子模块始终作为实时障碍参与避障。
节点拖动更新 position 后路径重新计算，重载从持久化位置重建时同样重新避障。
对应回归在 `test/edge-label-routing.test.ts`，真实浏览器链检查在
`test/flow-browser-check.ts`。

`public/react.css` 显式声明 `.react-flow .react-flow__edges{width:100%;height:100%;overflow:visible}`。
原因是 React Flow 只在容器中挂载一个 `<svg class="react-flow__edges">`，若其
布局宽高为 0×0，路径 DOM、stroke 与 marker 都存在但最终像素不可见。浏览器检查
同时断言该 SVG 的 CSS 尺寸与 renderer 一致、每条路径端点落在 Handle 中心、
以及 1440×900 截图中每条声明数据流至少有一个真实着色像素。下文表格中
`render.ts`/`renderScene` 行属于迁移前实现，仅作为历史对照保留。

## 入口诊断

旧默认模型五个顶层模块中仅解析边界有 children；八个顶层数据中仅 authored-model 有一层概念项。`src/app.ts:209–212` 根据选中模块 children 或数据 components 决定细化按钮的 hidden/disabled。因此原先主要是内容缺失，而非完全没有细化入口。新版提供实际阶段与字段；真实浏览器检查逐个主要模块并深入 Scene/geometry/edges/references。选择后使用“细化所选”；总览保留已有展开状态，可返回全图选择其它字段。

## 主要调用边界

| 模型边界/ID | 实码依据 | 保留的事实与限制 |
| --- | --- | --- |
| refresh-loop / fetch-gate | `src/app.ts:15` createRefreshLoop、`:214–219` fetchModel | pending/queued 串行；每两秒且页面可见才轮询；text 不变跳过 parse，失败后同字节恢复清错；计时器/Promise 不假造为业务数据流 |
| serve-model → fetch-gate | `src/server.ts:11` createServer、`:27` readFile、`src/app.ts:216` fetch、`:218` response.text | Node 实现从 configuredModel 读取 Buffer，输出 HTTP 正文字节；浏览器解码 string。当前 Docker 使用 Nginx，并不运行 server.ts。端口只抽象正文，不声称响应包装/状态码是正文成员；非GET/读失败分支见 server.ts:14–16,29–30 |
| fetch-gate → parse-model | `src/app.ts:30–38` → `src/model.ts:87` parseModel(text) | text:string 输入；JSON.parse 后 raw:unknown；不能把 raw 当 AuthoredModel |
| parse-model → commit-model | `src/model.ts:72–74,87–248`；`src/app.ts:36–40,220–237` | 同一 ParseModelResult 互斥联合，成功才解构 model/index 调 onModel。三个错误出口：JSON、schema、语义。多输出绑定只是相同返回契约的不同出口，不暗示它们同时执行 |
| semantic-index → parse-return | `src/model.ts:102–247` | 同函数共享 maps/issues；孩子是逻辑阶段，不是另有函数调用。issues 中非空会阻止成功结果。index 构造在返回成功前完成；diagram 不运行此判定 |
| commit-model → view-pipeline | `src/app.ts:220–237` | 新 model:AuthoredModel 与旧 current.model:AuthoredModel 为两个时间版本；模型用 previous-model 单独标识旧值，不把新值当旧值。首次加载没有 previous；过滤已存导航引用 |
| dom-actions → reduce-state | `src/app.ts:251–349` → `src/view.ts:90` reduceView(state,action,model?) | action 是 DOM 事件转换后的联合，不直接输入 deriveScene。模型边界组将 action 绑定至 reduce-state |
| reconcile-state | `src/view.ts:114–179` reconcileViewState(state,previous,current) | 用旧模型找删除祖先，用新模型找存在性、移动后的祖先；三个输入分开。旧/新模型同类型不等于同一个版本 |
| restore/reduce/reconcile → ViewState | `src/app.ts:74–85`；`src/view.ts:86–179` | 不同事件调用的返回值。模型内 restore→reduce/reconcile 画出初始 state 来源，后续事件闭包 view 保留/覆盖不另画时间自环；这是明确省略，不表示每次动作都重置到 restore |
| persist-state → restore-state | `src/app.ts:88–89,74–85` | 跨页面重载的 sessionStorage JSON；Set 转数组，notice 不持久化。只读指模型不写，导航会话可写。scale 用单独 :scale 键，不属于这份记录 |
| derive-scene | `src/view.ts:236` deriveScene(model,state) | **没有 ModelIndex 参数**；在内部用 modelPorts/modelIndexBindings 重建局部映射（425/435）。模型没有 index→deriveScene 边 |
| project-layout → route-scene → project-layout | `src/view.ts:420–422`；`src/routing.ts:133` | 默认先构造尚无 geometry 的 Scene，调用 routeScene(model,scene)，得到 RouteGeometry，赋 scene.geometry 后返回同一个 Scene；React 生产路径传 `geometry:false` 时跳过该调用，Scene.geometry 保持 undefined。图上的局部往返表示调用/返回，不是完整 Scene 先于它自身生成，不是迭代算法 |
| route-plan → route-normalize → route-crossings | `src/routing.ts:134–230`、normalizeRoutes:104 | 收集全部终端占用后执行任务/orthogonal；Stroke[]→RouteEdge[]→含 edges/junctions/crossings 的 RouteGeometry。RouteEdge[] 使用 route-geometry 的 edges 组件身份，不创建新业务数据；贡献引用仍逐段精确 |
| view-pipeline → svg-render | `src/app.ts:175–193`；`src/render.ts:14` | renderScene(canvas,inspector,scene,model,index,camera?)；model/index 明确从成功 commit 输入，Scene 从 derive，camera 从 cameraFor。它修改 DOM，返回 void，**没有 rendered-view JSON 输出** |
| camera-stage | `src/app.ts:110–145,251–267` | cameraFor(scene,view,dataContextId?,viewport?) 返回 viewBox string/undefined；viewport 带实际 width/height/scale。camera-runtime 是三个闭包变量摘录，不冒充真实 interface；运行态与 ViewState 分开 |
| svg-shapes / inspect-selection / parent-context | `src/render.ts:14–123,132–207,224–271`；`src/app.ts:175–193` | SVG replaceChildren 和 inspector 副作用；retainParentLabel 独立后调用；app 更新面包屑和按钮。DOM对象、CSS、Clipboard API和resize监听保持为描述，不虚构传输返回值 |
| commit-model → refresh-error | `src/app.ts:37,42–44,238–244` | issues 格式化为 Error；网络或绘制异常也走 catch（其它来源未逐条画边）。onError 不替换 current；onRecovered 清错误状态 |

## 字段来源与有限展开

| 数据身份 | 类型/字段依据 | 选择与省略 |
| --- | --- | --- |
| model-text / raw-json / http-body | `src/app.ts:30,216–218`；`src/model.ts:88–98`；`src/server.ts:27–28` | 严格区分字符串、unknown、HTTP正文字节；原子值不伪造字段 |
| authored-model | `src/model.ts:6–49` | id/root/data/connections；Module 的 ports/bind、changes、lineage；DataElement.components 递归只声明类型，不伪造无限树；元组明确 moduleId/portId |
| parse-result | `src/model.ts:54–74` | ok 是判别字段；model/index 只在成功存在，issues(path/message)只在失败存在。model/index 在各自独立身份展开完整字段；联合组件不是“成功对象包含失败对象” |
| model-index | `src/model.ts:59–70,102–247` | 十个Map字段均保留。parents 子→父，ancestors 模块→祖先；bindings 子key→父Endpoint，bindingPaths 逐级向上；dataScopes 含自身及组件；moduleAccess.inputs 仅来自实际接收和输入绑定传播，outputs 为声明输出范围。Map/Set在内存中不是数组 |
| view-state / view-action | `src/view.ts:6–24` | ViewState 六字段；Selection kind/id/endpoint 可展开。动作 type 决定 id 或 selection 是否存在；overview 无二者。expandedModules/expandedData 相互独立 |
| session-record / camera-runtime | `src/app.ts:74–89,157–161,251–269` | 序列化 shape 与闭包摘录明确标记；notice 不保存，scale 另键；并非新增真实类型 |
| scene | `src/view.ts:26–78,236–422` | 六字段；geometry 深入到 edges/references/endpoint，routes 深入 from/point/original/scope。children/branches 为有限递归类型末端；同类型其它出现可只标类型，避免展开无限重复 |
| route-geometry | `src/routing.ts:5–9` | edges 的 a/b、dataId/flowId/regionId、references、arrow；references 保留 routeIndex/endpoint/scopeId/target?/kind；crossings 保留 underFlow/overFlow，junctions 为 Point[] |
| strokes | `src/routing.ts:11,175–176` | points/dataId/flowId/regionId/reference/arrow；reference 是单个贡献，正规化后 references 为数组 |
| camera / error / previous-model | `src/app.ts:110–145,37–44,221` | 分别为viewBox字符串、unknown异常、重载前AuthoredModel版本；不与Scene或新model混合 |

Scene.geometry 与独立 RouteGeometry 中的同名字段使用不同组件ID，表示各自结构位置；不是引入两个互不相干的运行时几何类型。模型schema不能表达类型别名指向、泛型Map键值、联合互斥、值版本、闭包、in-place mutation或调用先后，因此用字段标签/说明与上表保留含义，不以假连线补齐。`route-geometry-edges` 的组件直连保留其所属几何，不把 edges 变成独立顶层业务身份。

以下明确省略：HTTP headers/静态资源全文，Zod内部实现、浏览器DOM类型全部属性、CSS树、Dijkstra队列内部细节、每个事件的重复调用与异步时间轴、递归类型无限展开、clipboard写入的独立数据图。没有省略主要输入参数而改画成不同类型；没有输出模拟执行结果。文字提及的控制步骤不代表均有传输线。

## 模块与连接逐项索引

以下索引来自人工编写的模型描述，源码依据见上表；不是源文件自动扫描产物。端口名区分同类型不同参数角色。模型更新时需复核源码符号与行号。

| 模块ID | 实现阶段与依据 |
| --- | --- |
| viewer-system | 直接人工溯源当前代码的实现模型；模块表示函数职责或同步处理阶段，不是服务拓扑。条件分支、闭包共享和递归类型限制见 docs/code-model-map.md。 |
| refresh-loop | app.ts:15–71,148–220。回调与闭包组合；不是独立后台服务。 |
| serve-model | server.ts:11–46。Node GET /model readFile→response.end；当前 Docker 用 Nginx 替代此适配器，浏览器契约相同。 |
| fetch-gate | app.ts:24–51,214–219。fetchModel→text；pending/queued 防重入，previousText 去重，同内容失败恢复。 |
| commit-model | app.ts:36–40,220–237。parsed.ok 失败抛错；成功解构 model/index；reconcile、paint、更新 current、persist。 |
| refresh-error | app.ts:42–44,238–244。onError 保留旧 current，onRecovered 清状态。 |
| dom-actions | app.ts:251–349。选择、细化、抽象、面包屑、总览触发 navigate/reduceView；刷新按钮触发 loop。 |
| parse-model | model.ts:87–247。JSON/结构/语义检查与成功结果；三个错误出口由 ParseModelResult 描述。 |
| json-decoder | model.ts:88–95。JSON.parse；语法失败直接返回 {ok:false,issues}，不进入 schema。 |
| schema-check | model.ts:96–100。AuthoredModelSchema.safeParse；失败返回 path/message，成功得到 shape.data。 |
| semantic-index | model.ts:102–238。共享局部 maps、issues；以下阶段是同次调用，不是并行线程。 |
| index-trees | model.ts:111–143。visitModule/visitData，收集父祖先、端口与组件；重复ID报错。 |
| validate-links | model.ts:145–193。逐层 bind、方向/范围、连接身份和公共祖先路径；receivedPorts 记录接收端。 |
| derive-access | model.ts:195–245。传播输入，dataScope、moduleAccess，检查 changes/lineage，构建 bindingPaths/dataScopes。 |
| parse-return | model.ts:228–247。issues 非空返回失败；否则返回 {ok:true,model,index}。早期失败也直接返回同一联合类型。 |
| view-pipeline | view.ts:86–422；app.ts:74–145。状态转换、布局与几何；不会调用业务操作。 |
| view-state-stage | app.ts:74–89；view.ts:90–208。下层为不同调用，不表示依次执行。 |
| restore-state | app.ts:74–85。读取 sessionStorage，过滤ID数组后转Set；异常/无记录返回 initialViewState。 |
| reduce-state | view.ts:90–112。输入 state/action/model?，输出 next；不消费 ModelIndex。 |
| reconcile-state | view.ts:114–179。输入 state/previous/current 三个参数；旧模型用于删除祖先回退，新模型用于存在性和新祖先。 |
| persist-state | app.ts:88–89。state 的 Set 转数组写 sessionStorage；不写 notice、不写 scale、不写模型文件。 |
| derive-scene | view.ts:236–422。实际阶段由下层表示；默认在返回之前运行 routeScene，React 生产路径传 `geometry:false` 跳过正交几何，避免细化/抽象时重复计算。 |
| project-layout | view.ts:237–407。布局模块、明确端口/绑定投影、通道、定位与面包屑；React 生产路径传 `dataBands:false, geometry:false`，关闭数据带布局与旧正交路由。 |
| route-scene | routing.ts:133–230。收集终端占用→正交路由→正规化→节点/交叉。 |
| route-plan | routing.ts:134–211。收集全部箭头端口 envelope、任务；orthogonal 对卡片/带/终端避障。 |
| route-normalize | routing.ts:104–130,212。normalizeRoutes，独立 references 数组，仅同 flow/region/data 合并。 |
| route-crossings | routing.ts:213–229。计算 junctions/crossings 并返回 RouteGeometry。 |
| camera-stage | app.ts:110–145,251–269。cameraFor；细化/抽象调整真实屏幕比例，缩放独立存储。 |
| pan-gesture-stage | app.ts:281–304。仅从空白画布启动；移动超过6px后才setPointerCapture并平移，pointerup/cancel释放；实体pointerdown不进入拖拽，避免后续select click被重定向。平移只改viewBox，不改模型、布局或比例。 |
| inspector-toggle-stage | app.ts:342–349。检查面板折叠是独立DOM状态，不写入ViewState或session记录。 |
| svg-render | render.ts:14–123；app.ts:175–193。paint 调用 renderScene，再保留父上下文和更新面包屑/按钮。 |
| svg-shapes | render.ts:15–123。模块、正规化路线mask/marker、端口、嵌套数据带；replaceChildren，设置viewBox。 |
| inspect-selection | render.ts:132–207。消费 model/index/scene.selection，展示明确输入输出、范围和稳定引用。 |
| parent-context | render.ts:224–271；app.ts:175–193。根据屏幕占用放置父名，必要时独立行；面包屑和细化按钮。 |

| 数据 | 输出端口 → 消费端口 |
| --- | --- |
| model-text | refresh-loop/model-text → parse-model/model-text |
| http-body | serve-model/body → fetch-gate/body |
| raw-json | json-decoder/raw → schema-check/raw |
| authored-model | schema-check/model → semantic-index/model, parse-return/model |
| model-index | semantic-index/index → parse-return/index |
| parse-result | parse-model/result → refresh-loop/parse-result |
| error | commit-model/error → refresh-error/error |
| authored-model | refresh-loop/authored-model → view-pipeline/model, svg-render/model |
| model-index | refresh-loop/model-index → svg-render/index |
| view-action | refresh-loop/view-action → view-pipeline/view-action |
| view-state | view-state-stage/state → derive-scene/state, camera-stage/state |
| scene | derive-scene/scene → camera-stage/scene |
| scene | project-layout/route-input → route-scene/scene |
| strokes | route-plan/strokes → route-normalize/strokes |
| route-geometry-edges | route-normalize/edges → route-crossings/edges |
| parse-result-issues | semantic-index/issues → parse-return/issues |
| route-geometry | route-scene/geometry → project-layout/geometry |
| scene | view-pipeline/scene → svg-render/scene |
| camera | view-pipeline/camera → svg-render/camera |
| view-state | restore-state/initial → reduce-state/state, reconcile-state/state |
| view-state | reduce-state/persist → persist-state/state |
| view-state | reconcile-state/persist → persist-state/reconciled |
| session-record | persist-state/saved → restore-state/saved |
| previous-model | refresh-loop/previous-model → view-pipeline/previous-model |
