# 架构

## 总体结构

```text
Original JAR / DAT
        ⇅
 tools/original/dat <--------------- original JAR patcher / tests
        ⇅
    @bobby/model::LevelMap
      ▲          ▲          ▲
      │          │          │
   Engine      Editor   @bobby/adventure
      ▲          ▲          ▲
      └----------- Web ------┘
```

Original DAT tooling 是原版格式互操作边界，不属于浏览器产品依赖链。Web、Editor、Engine 都不能依赖它。

项目同时服务三个目标：

1. 原版 Adventure 体验重制；
2. 全开放 Explore 与 Editor；
3. 用同一张语义测试地图在 Bobby Carrot 5 Remake Engine 与原版 Java ME Engine 中做差分验证。

格式互操作、地图内 gameplay、原版 Campaign 必须彼此隔离。

## @bobby/model

`model/` 是最底层的稳定语义合同，包含 Entity Map、地图规则、collection JSON 合同和 parser。地图结构、坐标、规则与已知 Entity 的声明字段由稳定合同约束；未知 type 和已知 type 的实例字段问题可以跨过读取边界，由 Engine 降级为可见的惰性占位符。地图 Entity 使用稳定语义 type；类型专属字段由 `EntityMapDefinition` 声明：

```ts
interface LevelEntity {
  type: EntityType;
  x: number;
  y: number;
  stackOrder?: number;
  [field: string]: JsonPrimitive | readonly string[] | undefined;
}
```

`LevelEntity.stackOrder` 省略时表示第 `0` 层；运行时生成合同省略层序时，Engine 才会根据完整 footprint 放到当前重叠范围的最高层之上。

字段与 `LevelMap.rules` 承载声明式地图 gameplay semantics。Fact、runtime state 和具体执行逻辑只位于 Engine；地图字段不表达 DAT、Catalog、Adventure 或 Editor 来源。Engine 始终只接收一份 `LevelMap`。

`LevelMap` 表示“能被玩/编辑的一张地图”。Model 还提供薄的 `LevelPatch` 与
`applyLevelPatches()`，供首页 Demo、Adventure 等地图生产者在 Engine 加载前对 clone
执行 `add / remove / set-fields / replace-type`。官方发行记录和 Campaign 节点信息由外层
Catalog / Adventure 持有。

## Original DAT tooling

`tools/original/dat/` 是原版格式唯一互操作边界：

```text
semantic Terrain/Object <-> original DAT byte
LevelMap <-> DAT level record
DAT package <-> metadata + level records
```

`tools/original/dat/mapping.mjs` 是唯一 DAT byte 与 atlas 坐标换算边界。原版 hex ID、record provenance 等信息只用于 tools、逆向研究、官方地图解码、原版 JAR patch 和相关测试，不进入 Web/Editor 产品功能。

Original 工具按单向依赖组织：`tools/original/cli.mjs` 是唯一根层命令入口；
`archive/` 负责 JAR/source 提取与解码，`adapter/` 负责 decoded 与 semantic Map 转换，
`catalog/` 负责 Campaign identity 和发布 metadata，`commands/` 承载 inspect / patch /
research 命令实现，`dat/` 持有 DAT codec 与 package/record 格式。CLI 和 BC5 Asset
Producer 调用这些职责模块，职责模块不依赖 CLI 或 `tools/assets/`。

`dynamic_slots` 属于原版 record 的序列化字段，由 `deriveDatDynamicSlots(LevelMap)` 派生。`verify` 对全部 530 条官方 source record 检查派生值与原值一致。

### DAT package 精确 patch

`replaceDatLevelRecord()` 只替换一个 one-based level record：metadata 与其它 record 原字节复制。这个能力用于测试和 Original JAR Validation Tool，不是用户地图的导入导出格式。

## Engine

`engine/` 是唯一地图内游戏规则实现。核心目标是：**给 Engine 一个纯语义 `LevelMap` 和少量运行配置，就应当能够独立把这张地图完整地玩起来。**

Engine 负责：

- `Game` / `World`；
- 移动、碰撞、机关与动态实体；
- 地图内 Timer、死亡与完成条件；
- Camera / Renderer；
- 基础 Gameplay HUD 的状态与渲染；
- 可配置 Screen Joystick 的渲染与拖动输入；
- Audio 抽象，以及地图基础、机关覆盖与终局音乐协调；
- semantic Definition 与 Object Layout；
- 通用 `InputController`。

`GameplaySession` 位于浏览器 `Game` 与 `World` 之间，持有一局地图的固定 Tick、
正式 gameplay 初始化、语义输入提交和历史记录。浏览器 `Game` 负责实时驱动与表现；
无头 Replay Runner 直接驱动同一个 Session。Replay 执行合同见
[`contracts/replay.md`](contracts/replay.md)。

`GamePresentation` 集中持有 Renderer、Camera、VisualRuntime 与 PresentationClock；
`GameDebugControls` 集中持有 Debug Sidebar、调试时钟和 actor 调试操作。`Game` 保留公开
API、GameplaySession 编排和 WorldEvent 发布。

Game 的关卡输入只有纯 `LevelMap`：

```text
LevelMap(anchor entities + type-owned fields)
       ↓ Game.loadLevel
Entity Layout expansion
       ↓
Runtime World occupancy
```

多格 Entity 展开时保留同一个 runtime Entity identity，因此所有 footprint Presence 都读取同一份实例字段与 runtime state。

判断一条规则属于 Engine 还是 Adventure 时，优先问：**脱离 Campaign，单独加载这张 `LevelMap` 时规则是否仍然应该成立？** 如果成立，它就是地图内 gameplay rule，进入 Engine；只有章节、跨关存档、永久经济等 Campaign 语义进入 Adventure。

Catalog、release、chapter、difficulty、HTTP、JAR、DAT mapping 等产品/来源信息由 Engine 外层系统负责。

### Engine 内部职责

Engine 内部按 `World / Mechanism / Entity` 分工：World 持有时间、空间、调度、移动裁决与提交；Mechanism 实现可复用的地图规则；Entity 定义对象身份、状态、Fact 投影、机制组合与专属行为。`Fact` 是语义查询接口，`Behavior` 是 hook 调用协议。概念引用图和完整边界见 [`Engine 机制合同`](contracts/engine-mechanisms.md)。

Engine 使用固定 gameplay 生命周期与 Definition Registry 协作：

```text
InputController
       ↓ semantic action
Game / World transaction
       ↓
Movement Pipeline
passage → interaction → commit → leave/enter → goals → active rules
       ↓
WorldEvent
       ↓
Renderer / Audio / Web
```

Gameplay hook 使用同步函数调用，执行顺序由 World transaction 明确控制。`WorldEvent` 描述已经发生的世界事实，供表现层和产品层消费。

源码职责按以下边界组织：

```text
engine/src/world/       Runtime state、只读查询协议、调度、移动裁决与提交
engine/src/fact/        共享 Fact 标识、语义与注册表
engine/src/mechanism/   Pipeline 和 Entity-bound 通用规则
engine/src/entities/    具体对象的 Definition、组合与专属行为
```

`EngineEnvironment` 统一装配 Entity Catalog、Fact / Mechanism / Behavior / Action / Goal / Visual / Callout Registry 与 Actor Policy，再由 Session 创建 World。Gameplay、Replay、表现层、校验和 Editor 预览必须消费同一环境。World 的固定阶段调用 Pipeline Mechanism，Entity Definition 显式组合 Entity-bound Mechanism；两者都通过 World 的提案和命令协议执行，不由 Fact 自动绑定 Behavior。

Engine 允许一张地图包含多个 Bobby Actor。每个 Bobby 的背包和生命周期归属于自身 Entity state；`GameplayState.actors[]` 提供完整状态，`primaryActorId / player / facing / inventory` 是 primary actor 的便利投影。任一 actor 死亡即结束关卡，移动事务负责多人目的格冲突与不可重叠约束。

### 输入边界

Engine 的 `KeyboardRuntime` 管理浏览器键盘监听、输入范围、作用域与按键生命周期。
`InputController` 注册游戏按键；Web 注册页面、全局命令与弹窗。共享实例由 `BobbyApp`
持有并通过上下文及 Vue 注入传递，Game Session 和 Embed 预览借用同一实例。
Engine 独立运行时由 `InputController` 创建并销毁自己的实例。
Web 的 `WebKeyboard` 只定义产品层次和 DOM 焦点；配置与完整行为见
[`键盘与焦点`](features/keyboard.md)。

`InputController` 与 `ScreenJoystick` 是 Engine 提供的通用浏览器 gameplay 输入能力：

```text
Keyboard / Pointer / Wheel / Pinch       Engine ScreenJoystick
                  │                     render + drag vector
                  │                              │
                  └──────────────┬───────────────┘
                                 ▼
                         InputController
                                 │
                                 ▼
    move / held direction / undo / redo / restart / pan / zoom / debug
                                 │
                                 ▼
                                Game
```

能力通过配置逐项开关：`movement / undo / restart / pan / zoom / debug`。Controller 不认识 Adventure、Explore 或 Editor 页面。

Engine `ScreenJoystick` 负责半透明圆形底座和球头的渲染、pointer capture、dead zone、主轴方向、方向迟滞与回中，并将结果送入同一个 `InputController` held-direction 路径。调用方通过 Runtime Config 决定是否启用、透明度和安全区域。

Bobby 的 `controller` 字段使用从 `0` 开始的数字通道，省略时属于通道 `0`；`mirrorX / mirrorY` 组成该 actor 的方向变换。`GameplaySession` 将浏览器输入源映射到通道：单通道时方向键与 WASD 共同控制 primary 通道，双通道时二者分别控制通道 `0` 与 `1`。

外部宿主控件仍可调用 `InputController.setHeldDirection()`，用于无障碍控制器或产品自定义输入；这是一条扩展入口，不承担基础 Screen Joystick 实现。Editor Authoring 输入属于 Editor；Editor Play Test 直接启用 Engine Gameplay Input。

### 通用运行时事件接口

Engine 使用通用 `WorldEvent` 表达地图内事实。`Game.onWorldEvent()` 暴露事件流，例如：

```text
collect-bonus-coin
collect-golden-carrot
complete
death
missing-item {
  actorId,
  entityId,
  x,
  y,
  data: { item }
}
object-interaction {
  requestId,
  actorId,
  entityId,
  objectType,
  role,
  action,
  x,
  y
}
```

`missing-item` 由地图机关报告缺少 Gas、Lock Key、Kite、Shovel 或 Bean 的语义事实。
Engine Presentation 将它映射为锚定 Bobby 的 Canvas Callout；图标、闪烁时序和
`aria-live` 文本都属于表现层；World 保存 gameplay 状态，Replay 记录已裁决的语义输入，
包括一次没有位移的受阻尝试。
完整功能合同见 [`features/world-callouts.md`](features/world-callouts.md)。

成功打开锁是一个普通 Object interaction：

```text
object-interaction
objectType = ObjectId.LOCK
action = "open"
```

触碰或进入可对话角色的 Presence 是普通 Definition-driven Object interaction：

```text
LevelEntity.dialogue
        ↓
Object Definition interaction behavior
        ↓
dialogue-request（World→Game 私有）
        ↓
Engine GameplayDialogController → GameplayDialogView
```

固定对白是随 JSON 地图传播的字面字符串或字符串数组。Engine 在每次接触时从第一段开始，
数组在同一个对话框内依次翻页；结束后按 `(actorId, entityId)` 抑制 500ms 内的重复打开。
这类请求由 `Game` 消费，不进入 `onWorldEvent()` 或 `onInteractionRequest()`。复杂条件对白与
购买必须使用不含 `dialogue` 字段的 Entity，由宿主监听 `onInteractionRequest()` 后处理；
宿主只可调用公共 `GameplayDialogController` 或提交封闭 Gameplay Intent，不能取得
BehaviorContext、WorldQuery 或 CommandQueue。Web 在处理外部请求期间持有
`blocking-interaction` lease，由它暂停 World、阻塞输入并终止进行中的 Replay 录制；
Controller 在实际展示期间再持有可叠加的 Engine dialogue lease。
`InputController` 在 Dialog 激活期间把 Keyboard、Pointer Swipe、Screen Joystick 与外部
方向控件归一化为逻辑输入，并交给 Controller 持有的模态消费者；World gameplay 保持暂停，
输入采集本身继续工作。`GameplayDialogView` 是 Controller 内部无 World 与浏览器输入监听的
DOM View。
Replay 只回放 Engine gameplay 动作，播放不会重新请求宿主交互。

Adventure 专用 Campaign 语义保持在 `@bobby/adventure`；Engine API 维持通用 gameplay/runtime 边界。

### 地图内 Timed Challenge

地图实例可以通过 Lock 的类型专属字段声明限时挑战：

```text
Lock.deathCountdownSeconds = 60
```

`deathCountdownSeconds = 0` 表示不创建倒计时。Lock 的 `requireKey` 缺省为 `false`；
为 `true` 时，Engine 要求 Bobby 携带关卡内 `lock-key`，开锁成功后消耗一把。

运行关系：

```text
载入带 deathCountdownSeconds 的 Lock
        ├─ waiting -> HUD 冻结显示完整时长
        └─ 成功开锁 -> running
                         ├─ Golden Carrot -> clear
                         ├─ complete / death -> clear
                         └─ timeout -> death
```

计时生命周期属于当前 `Game`。Undo 同时恢复 World Snapshot 与计时快照；Restart / loadLevel 重置计时。`game.timedChallengePhase` 与 `game.timedChallengeRemainingMs` 供展示层读取。

这条规则不含 Adventure 语义，因此自定义 JSON、Explore 与 Editor Play Test 都可以直接使用。

### Engine 语义组合

```text
World
├─ EntityStore / SpatialIndex / Fact projection / Selector Index
├─ Behavior dispatch / WorldClock / RuntimeAction / WorldMotion
└─ movement adjudication / atomic commit / Snapshot / Outcome

Mechanism
├─ Entity-bound：Dialog / Object Interaction 等通用 hook
└─ Pipeline：Passage / Push / World Metrics / Reach Aggregation

Fact
└─ FactDefinition / FactRegistry：跨层共享的语义协议

Entity
├─ EntityDefinition：Type / footprint / EntityFacts / PresenceFacts
├─ 显式 Mechanism 组合与对象专属 Behavior
└─ EntityInstance：identity / anchor / gameplay state
```

Map Entity 在 Engine World、Editor 预览、校验和 footprint 查询中统一使用 canonical
type，并直接取得同名 Definition。`windmill` 的方向、`egg` 的填充状态等运行阶段由
Engine runtime state 表达；Engine 运行过程中生成的 Fireball、豆茎中间段等临时实体
使用 Engine 私有身份，不进入 Model API 或 LevelMap。

Fact 是跨层只读语义接口，Behavior 是 World 调用规则的 hook 协议；两者都不是额外层级。World 依赖通用 Entity ID、状态和 Presence 协议，但不导入具体对象实现。通用 Mechanism 通过 World 查询当前 Fact 并提出策略或命令，具体 Entity 定义负责组合。玩法格子查询默认读取由实例 `stackOrder` 与 `contact-cover` 派生的接触栈；完整空间栈只向 Render、Editor、Debug、目标查询和显式对象特例开放。

Editor authoring catalog 的可持久化类型由 Model `EntityMapDefinition` 声明；Engine 私有临时
Entity 因缺少该定义，不进入 Editor。Editor definitions 决定 Palette、Surface、隐藏、分组与
创建入口。Model `EntityMapDefinition.fields` 描述可持久化字段；Editor Inspector 结合字段
合同与 Editor 专属策略生成控件，Engine Catalog 提供 footprint 和视觉解析。

当前只需要简单实例属性。不要提前扩张为脚本系统、通用表单引擎或对白树。

## @bobby/adventure

`adventure/` 描述“原版 Bobby Carrot 5 如何把地图组织成一场完整冒险”，只依赖 `@bobby/model`。

它负责：

- 连续 1～40 章 Campaign identity；
- 每章 `1,2,3,bonus-1,4,5,6,bonus-2,7,8,9,10` 顺序；
- 5 个特殊场景的语义身份；
- Adventure Save contract；
- 全局经济、关卡完成奖励结算与永久升级；
- Adventure session plan；
- Bonus Lock 永久钥匙投影和永久商品购买等 Campaign 规则；
- 在基础 `LevelMap` 进入 Engine 前按声明式规则新增、删除或增强 Entity。

每张 Adventure 内容的数据集中在 `adventure/src/augment/`。`catalog.ts` 是审阅入口，
同一个 `AdventureAugmentation` 声明静态 `levelPatches`、可选
`levelPatchesFunction(save)` 与
可选 `interaction(context)`：前两者在加载前形成 session map，后者直接处理 Engine 的
通用 `object-interaction` 请求。补丁执行器位于 Model；Adventure 的经济归约和交互端口
分别位于 `interactions.ts` 与 `types.ts`，场景配置不
散落到 Web 路由或 Engine。

地图准备顺序固定为：

```text
base / official LevelMap
        ↓ adventureAugmentationFor(contentId).levelPatches
        ↓ adventureAugmentationFor(contentId).levelPatchesFunction(save)
        ↓ @bobby/model::applyLevelPatches
Adventure session LevelMap
        ↓
Engine Game.loadLevel(LevelMap)
        ↓ Web 在首次加载与后续 level-loaded 时适配 Session plan
AdventureSessionPlan.initialLockKeys → add-actor-inventory-item

Engine object-interaction
        ↓ Web 只做边界适配
adventureAugmentation.interaction(context)
        ↓
GameplayDialogController / Save / public Engine effect
```

通用补丁可以新增 Entity、按 selector 删除 Entity，或覆盖 Lock
`requireKey / deathCountdownSeconds` 等已经由 semantic Definition 定义的实例字段；Engine 不知道
这些值来自 Adventure，也不区分官方地图、Editor 地图或其它生产者。固定多页对白
通过 `dialogue` patch 直接进入纯地图；依赖永久道具的条件对白由
`levelPatchesFunction(save)` 在加载前写入地图。购买写在地图的 `interaction` 回调中，
Web 只为回调提供对话展示、存档提交与公开 Engine effect 端口。
Engine 只报告本局的
收集事实；Web session 暂存本局 Bonus Coin 与 Golden Carrot 数量，Adventure 在关卡
完成归约中把奖励与进度一起提交到 Save。死亡、重开或退出不会提交本局奖励。

Base/UP、DAT byte、pack file、record SHA、JAR 等 archive provenance 属于 Catalog / DAT 工具链；HTTP、DOM、localStorage 属于 Web adapter。

### 原版 Bonus 地图增强

Adventure 根据 Campaign node 判断 Bonus 关，并把原版 60 秒策略写入 session 地图的普通 Entity 字段：

```text
Bonus LevelMap
   ↓
Beaver.dialogue = ownsPermanentKey ? 已持有钥匙提示 : 商店引导
Lock.requireKey = !ownsPermanentKey
Lock.deathCountdownSeconds = 60
AdventureSessionPlan.initialLockKeys = ownsPermanentKey ? 1 : 0
   ↓
Engine
```

Web 把 Session plan 中的一枚钥匙通过通用 Engine effect 发给 primary Bobby，并在 Adventure
重载关卡后重复这项投影。此后 HUD、开锁、倒计时、成功取消和超时死亡都由 Engine 执行。
Adventure 不持有第二套 gameplay runtime。

## Official content / Catalog

原始档案身份与玩家 Campaign 身份分开：

```text
archive identity: base/up09 + packFile + source record
campaign identity: chapter 1..40 + level/bonus
public identity: 1-1 / 1-bonus-1 / ... / 40-10
```

10 个 JAR 共 530 条 source record，去重后是 485 个唯一 DAT map：

- 480 个正式 Campaign map；
- 5 个共享 Special Scene。

`00.dat` 的五张地图分别是 Beaver Shop / Cloud 9 / Dream Machine / Dreamland Reward / Campaign Intro。

## Explore content / Custom Map Catalog

Explore 使用 collection 组织所有自由游玩内容。`tools/assets/collections.json` 定义 collection
顺序、discovery 可见性与 Producer；Collection 的 `name / tag / description` 以及筛选器与
筛选项文案由 `i18n/src/locales/collections/` 按 Collection ID 和稳定 filter/option ID 定义：

```text
custom-maps/<collection>/<map>.json
custom-maps/<collection>/<chapter>/<map>.json
        ↓ build
assets/maps/index.json
assets/maps/<collection>/index.json
assets/maps/<collection>/<map>.json
```

源码目录负责内容归类：collection 下的一级目录决定 chapter，根目录中的地图没有 chapter，chapter 目录内不允许继续嵌套目录。同一 collection 混合两类地图时，根目录地图先作为无章节内容进入 index，随后按 chapter 与 map ID 排列章节内容。manifest 负责 collection discovery，其可选 `chapters` 只补充已存在 chapter 的展示信息；`visible: "dev"` 只在 `npm run dev` 时进入 discovery index。每个 collection 的 `index.json` 独立承载展示、搜索和筛选 metadata；游玩和编辑入口直接加载同目录下的纯 `LevelMap`。

BC5、Robo 2、LOMA 与 Novoban 使用 `tools/assets/` 中的显式 Producer；人工维护的
collection 使用 directory Producer 读取 `custom-maps/`。统一 Collection Publisher 校验并
规范化 MapDocument、原子发布每个 collection 目录，并在全部可见 collection 就绪后生成
`assets/maps/index.json`。discovery index 只保存 `id`；详细索引只保存卡片尺寸、筛选、
章节与地图列表。筛选定义只保存稳定 ID、选择方式和图标，Web 在展示边界使用
`collections.<id>.*` 解析当前语言；SEO 使用同一份双语 Collection catalog 生成路由文案。

LOMA 与 Novoban 的来源文本、parser 和 Producer 分别归入自身目录，共用的 XSB 与主题
地形转换归入 `tools/assets/pushbox/`。Robo 2 的 JAR、格式、转换、美术覆盖和 Producer
统一归入 `tools/assets/robo2/`。

每章 1～3 星难度直接读取原版 DAT chapter metadata `packType`。

## Editor

Editor 持久化 `MapDocument extends LevelMap`：

- `schemaVersion` 与可选的 `meta.game / name / author / note`；
- semantic `entities[]`；
- `LevelEntity` 类型专属顶层字段；
- multi-cell 只保存 anchor。

用户地图的长期内容格式是 JSON，浏览器 Data Exchange 为它提供统一传输表示：

```text
TextBox / Clipboard / File / Share URL
     ↓ @bobby/exchange decode
unknown JSON
     ↓ shared map parser
EditorLevel / LevelMap
```

Editor 不导入、不导出 DAT，也不生成 DAT-backed URL share。Exchange payload 只编码 UTF-8 JSON，并与 Map schema 版本保持独立。完整合同见 [`features/data-exchange.md`](features/data-exchange.md)。

`@bobby/exchange` 位于 Model 之上、Web 与 Embed 之下，统一负责 transport 与地图导入边界。它不执行 HTTP 请求、不访问 storage，也不包含 UI；Embed 的 `mapUrl` 只负责下载文本，下载结果与 `map` 一样交给该包解码和解析。

Inspector 根据 Model 字段合同与 Editor definitions 生成属性编辑控件。`dialogue` 使用可增删的多行文本框编辑同一会话的每一页对白；Lock 的 `deathCountdownSeconds` 通过同一通用路径编辑，二者都由 JSON round-trip 保留。

Editor Play Test 把 Draft 转成纯 `LevelMap` 后调用正式 Engine；所有地图内 gameplay 规则与普通游玩使用同一实现。

## Web

Web 是浏览器产品壳：Home、Explore、Adventure UI、Editor route、Settings、Data Exchange、localStorage/file adapters 和 Result 流程。

Web 不依赖 Original DAT tooling，产品 `dist/` 也不发布 DAT browser module。

产品路由按页面动态加载实现代码与样式。Home 首屏挂载完成后才在浏览器空闲期预取 Adventure、Explore discovery 与默认 collection index；Adventure / Explore 游玩页在当前地图就绪后空闲预取前后相邻地图。Catalog discovery、collection 与 Adventure index 分别缓存，页面只等待自身渲染所需的数据。

Web 的通用 Game Session 负责提供 `LevelMap + Runtime Config`、组合 Engine 生命周期并展示通用 `dialog` WorldEvent；它不实现基础 HUD、Screen Joystick 或地图规则。

Web 源码按产品职责组织：

```text
web/src
├── app/                 Vue 根应用、路由协调与页面生命周期合同
├── shell/               通用 TopBar、BottomBar、Identity、Action 与 ShellConfig
├── app/dialogs/         Settings、Help 等产品级 Dialog
├── app/settings/        全局设置状态与运行时应用
├── pages/<mode>/        页面组件、页面挂载器与页面私有交互
├── runtime/game/        Web 对 Engine session 生命周期的适配
├── services/            Audio、Catalog 与产品资产访问
├── offline/             站点离线资源、版本检查与 Service Worker
├── storage/             浏览器持久化适配
├── app.ts               Web 入口
└── vue-env.d.ts         Vue SFC 类型声明
```

Web 用户偏好使用一条版本化 `bc5r:setting` JSON record。`locale`、`theme`、
`audio`、`controls` 和 `editor` 偏好由 `storage/settingsStorage.ts` 统一解析和
写入；Theme、I18n、Shell、Audio 与 Editor 页面只负责把设置应用到各自的
运行时能力。首次读取时，浏览器语言和指针类型参与默认值计算；写入时始终
保存完整的 schema v1 文档。

I18n catalog 的值可以是字符串或按展示顺序排列的字符串数组；`t()` 与 `tArray()`
分别读取两种形状，Web 使用对应的类型化入口。项目自有的首页与 Adventure 多页对白
在进入关卡时按当前语言生成 `LevelEntity.dialogue` 字面文本。本局地图持有加载时的文本；
切换语言后重新进入关卡时使用新语言，自定义地图的字面对白始终由作者提供。

首页 `/` 与 `/en` 分别固定为中文和英文，并在构建时预渲染同一套 HomePage。
直达首页时，URL 语言优先于浏览器语言和已保存偏好，并作为后续页面的语言偏好保存。
首页内切换语言时同步更新首页 URL；应用内返回首页时使用当前语言对应的入口。
Explore、Adventure、Editor 等页面沿用现有路径和语言设置机制。
预渲染产物与 hydration 边界见 [`开发与构建`](development.md)。

Open Graph 与 Twitter Card 共用 `web/src/seo/shareImage.js` 的分享图定义，图片保存于
`assets/seo/og-preview-zh-CN.png` 与 `assets/seo/og-preview-en.png`，均为 1200 × 630 PNG。
构建时首页按 URL 选择语言，其它页面使用中文分享图；浏览器运行时首页仍按 URL 选择，
其它页面跟随当前语言。两条路径均输出绝对图片 URL、图片说明与 Open Graph 尺寸，
Twitter 使用 `summary_large_image`。HTML 设计稿与原始游戏截图保存在 `tools/seo/`。

页面相关的 TypeScript 与 `.vue` 文件共置在对应 `pages/<mode>/` 中。Web 根目录不承载页面实现、运行时服务或模糊的通用工具模块。

Result 的“下一关 / 重玩 / 返回章节 / 编辑地图”等动作属于 Web，因为这些动作描述的是游戏结束后的产品流程。

### 离线游玩

设置页按需加载下载器。默认在线按原有路径请求游戏内容，首次下载才注册当前站点
根路径的 `sw.js`。安装资源、切换运行模式和更新版本可分别执行。两种运行模式
共用现有存档、偏好和编辑器存储。离线下载的版本、文件数及大小以
[正式构建清单](development.md) 为准，大小按解压后的内容计算。

`web/src/offline/` 在站点路径下分别使用 IndexedDB 保存模式与版本、Cache Storage
按 SHA-256 保存文件。下载器限并发请求，通过专用请求头绕过离线拦截，写入前校验
内容。版本描述与清单必须匹配。下载取消或失败时，已校验的文件可供下次复用。
安装完成后在同一个 IndexedDB 事务中提交模式和清单，再回收多余内容。
验证并修复按已安装版本逐项核对，服务器只提供更新版本时由玩家决定是否更新。

Worker 在导航或进程恢复时读取运行模式。离线模式按请求路径从已安装清单选取内容，
公开路由与历史路径使用对应的 HTML，地址栏保留原始查询参数和片段。第三方统计
请求交给浏览器。独立 Embed 脚本和外部地图地址需要联网。Worker 的安装与激活
独立于游戏版本。写操作由 Web Locks 串行执行，切换模式或替换正在使用的离线版本
前提醒玩家保存进度，提交后通过 BroadcastChannel 通知其他游戏标签页刷新。

离线启动、恢复联网和页面回到前台时，距上次成功检查满六小时才自动查询版本。
手动检查可随时进行。已知版本只查询版本描述，发现新版时再读取清单并统计本机
缺少的内容。下载由玩家确认。清除操作只处理当前站点的离线资源与元数据。

### Product Shell 与 GameStage

Web 使用页面无关的 Generic Shell 组织 TopBar、Content 和 BottomBar。页面提交 `ShellConfig`；Music、Settings、Help 与 Dialog 由 App 层解释，Shell 不持有 mode 或业务语义。完整合同见 [`contracts/web-shell.md`](contracts/web-shell.md)。可游玩页面共享同一个 GameStage 组合：

```text
GameStage
├── Engine Gameplay Layer
│   ├── Renderer Canvas
│   ├── Gameplay HUD
│   └── Screen Joystick
├── Debug Inspector
└── Product Result Overlay
```

Engine 持有基础 Gameplay HUD 的语义、地图内状态、Timer 与渲染，也持有 Screen Joystick 的渲染和交互。Web 为 Engine 提供 GameStage 容器与 Runtime Config，并在其上组合产品 Overlay。Result 从 `GameplayState.elapsedMs` 读取游戏内用时，Web 只负责格式化、模式导航和 Result 动作。具体信息架构与交互见 [`features/ui.md`](features/ui.md)。

Engine HUD 使用统一布局约束并锚定在 GameStage 右上角：第一行是全体共享的目标计数，第二行是 primary actor 的地图内道具；存在第二个 Bobby 时，第三行显示 secondary actor 的道具。各产品模式只配置 HUD 能力，不重新实现道具布局。

Welcome Demo、Adventure、Explore、Custom Play 和 Editor Play Test 都创建正式 Engine session。它们通过输入能力、Camera 限制、外层进度和 Result 动作表达差异，不维护各自的 gameplay 实现。

### Explore

- 40 章全部开放；
- 平铺浏览；
- 筛选、随机、DEBUG、自由缩放；
- 使用独立的自由浏览进度；
- 可以把官方地图 clone 到 Editor，再以 JSON 继续编辑。

### Adventure

Web 提供竖屏容器、章节/关卡列表、存档文件导入导出等浏览器表现层；Campaign 规则来自 `@bobby/adventure`，地图内规则来自 Engine。

Adventure 在桌面也限制为原版式 portrait viewport，并设置 Camera 最小 zoom，保持谜题的信息边界。多人地图的 Camera 会为所有 Bobby 共同构图；为保证两者始终可见，该构图可以临时低于产品配置的最小 zoom。

正式 URL：

```text
/explore
/explore/novoban
/explore/loma
/explore/engine-lab
/explore/play/original/1-1
/explore/play/novoban/01
/explore/play/engine-lab/portal
/adventure
/adventure/chapters
/adventure/chapter/1
/adventure/play/1-1
/settings
/edit
/edit/test
```

`/explore` 直接显示 Original Tab。Explore gameplay 使用
`/explore/play/<collection>/<map-id>`。Editor clone 通过 `/edit#map=<collection>/<map-id>`
读取来源后立即消费 fragment；Play Test 使用 `/edit/test` 读取 autosave 副本。
路径由 Web 的集中 route builder 生成。

已发布路径迁移由 `web/src/app/routeMigrations.js` 的单向映射表统一声明。运行时在页面
解析前使用 `history.replaceState()` 切换到正式路径，并保留 query 与 fragment；构建流程
根据同一张表为历史路径生成 route shell，其 canonical metadata 指向正式路径。地图、
collection 与存档始终只使用当前 ID，不把历史别名带入产品数据合同。

服务器负责 app-route fallback；静态资源路径按真实文件提供。

## Adventure Save

Save 是带明确 `scope` 的版本化纯 JSON；Adventure 使用 `adventure`，每份 Explore collection 使用 `explore/<collection>`。`@bobby/adventure` 负责 Adventure Save 的 parse/normalize/serialize，Web 负责 Explore Save、localStorage 与文件导入导出。

Adventure Save 只保存已经结算的全局经济。每次进入关卡都使用完整 LevelMap；Web session
暂存本局收集数量，只有 Engine 报告关卡完成时才由 Adventure 与 Campaign 进度一起提交。
死亡、重开或退出会丢弃暂存奖励。

购买请求来自 Engine 的 `object-interaction`。对应地图的 Adventure interaction 回调
调用纯经济归约，并通过宿主端口展示选项、持久化 Save。购买成功后，回调请求通用
`commit-entity-replacement` intent 提交给当前 World；Adventure 在重开与下次载入地图前
通过 `levelPatchesFunction(save)` 生成同一替换补丁。Bonus 关在加载前根据永久钥匙状态
写入 Beaver 引导对白和 Lock 的 `requireKey`，并固定设置 60 秒死亡倒计时；Beaver 对话
由 Engine 的地图字面对话机制处理。持有永久钥匙时，Adventure Session plan 同时声明
一枚开局关卡钥匙，由 Web 在首次加载和后续 `level-loaded` 时通过通用 Engine effect 发放。

Replay 的确定性边界是一张独立 LevelMap；Adventure Save、全局经济、永久商品和按 Save
生成的动态补丁属于 Campaign 会话，不由单关动作回放重建。Adventure 中的 Replay 仅为
DEV 单关调试工具。

## Original JAR Validation

验证闭环：

```text
Editor semantic JSON map
      ├──> Bobby Carrot 5 Remake Engine
      └──> Original Adapter
                    ↓
        tmp/original-patch/encoded
                    ↓ tools/original/dat encode
                    ↓
               patch one original DAT record
                    ↓
               original Java ME Engine
```

CLI：

```bash
node tools/cli.mjs original patch \
  --in custom-maps/original-patch \
  --out tmp/original-patch
```

输入目录的 JSON 文件名是目标 public ID；工具通过 Catalog provenance 找回原始 JAR / DAT / slot，并按 JAR 合并输出。Adapter 先按 `tmp/assets/bc5/decoded/<release>/levels/<pack>-<slot>.json` 的合同生成可审阅中间地图；默认输出位于 `tmp/original-patch/encoded/`，DAT encoder 重新读取该中间地图后再打包 JAR。

Patch 默认使用 `original/official/` 普通版 JAR。传入 `--hd` 时使用
`original/official-hd/` 高清版，并把输出命名为
`<release>-patched-<timestamp>-hd.jar`；两种输出共用同一 encoded DAT 中间合同。

## Tools / Assets

`original/official/` 与 `original/official-hd/` 是不可变原始输入。统一资产任务图把 BC5 和
Robo 2 的可审阅阶段产物保存到 `tmp/assets/<producer>/`，把地图、Adventure index 与美术
原子发布到 `assets/`。任务缓存保存输入摘要、依赖结果和输出清单；`npm run dev` 使用同一
任务图的 `inputs` 按 Producer 分组监听和增量重建；完整重建在隔离目录成功后整体提交
`assets/`。

DAT 只在这些工具/验证路径需要时编译；正常产品输出不复制 `dat/dist`。

## 依赖规则

允许：

```text
model <- tools/original/dat
model <- engine
model <- adventure
model + engine <- editor
model + engine + adventure + editor <- web
Original Adapter/Patch -> tools/original/dat + model + original assets + generated metadata
```

禁止：

```text
engine -> adventure / DAT byte / Original DAT tooling / Catalog / HTTP
adventure -> engine / DAT / JAR / archive release fields / DOM / localStorage
model -> DAT/JAR/gameplay/Campaign
editor -> Original DAT tooling / DAT import-export / DAT-backed URL share
web -> Original DAT tooling / DAT feature / DAT browser module
World -> per-object multi-cell synthesis switch
web filter -> MutationObserver patch another page
```
