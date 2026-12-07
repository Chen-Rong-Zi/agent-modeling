# 默认模型：代码到模型映射

事实来源是当前仓库代码，人工读取函数、类型、调用和字段消费后整理；不是从需求、目标架构或文件目录推导。范围是本地只读查看器的主要处理路径。模型不是执行引擎，连线表达值的传递/读取，不能用它推断时间顺序或所有分支同时执行。

## CLI schema extension (2026-12-07)

`src/model.ts` now also accepts optional `connections[].flow` and top-level
`chains`. The packaged CLI validates the flow payload, producer/consumer
boundaries and chain references, but the React Flow renderer never consumes
these fields. Rendering, viewport interaction and navigation behavior are
unchanged. See `README.md` for the CLI boundary and projection limits.

## 原生 React Flow 迁移（2026-12-05）

生产入口改为 `src/react/main.tsx` → `src/react/App.tsx`。React Flow 独占视口
平移/缩放、节点渲染和边缘渲染：`makeNodes` 只生成模块节点，
`nodes.tsx` 在模块 DOM 内渲染真实 source/target `Handle`。`makeEdges` 用官方
`BaseEdge`/`EdgeText` 组合的自定义 Edge，数据名称通过 `label`+`labelShowBg`
直接标在模块间连线上；路径默认 `bezier`（`?edge=straight|smoothstep` 仅用于对比），
并连接官方 `ArrowClosed` marker。旧
`endpoint-overlay`、`__route_anchor__` 与逐段自绘 route path 不再进入生产路径；
`src/render.ts`、`src/routing.ts` 的几何计算仅保留为语义/回归对照。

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
| project-layout → route-scene → project-layout | `src/view.ts:420–422`；`src/routing.ts:133` | 先构造尚无 geometry 的 Scene，调用 routeScene(model,scene)，得到 RouteGeometry，赋 scene.geometry 后返回同一个 Scene。图上的局部往返表示调用/返回，不是完整 Scene 先于它自身生成，不是迭代算法 |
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
| derive-scene | view.ts:236–422。实际阶段由下层表示，routeScene 在返回之前运行。 |
| project-layout | view.ts:237–407。布局模块、明确端口/绑定投影、通道、定位与面包屑；React 生产路径传 `dataBands:false`，关闭数据带布局。 |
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
