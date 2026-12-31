# Mixed Clock + Runtime Action Architecture

## Decision

BC5R Engine 使用：

```text
混合时钟 + Entity / Behavior + RuntimeActionScheduler
```

不引入第二套 `GameplayActor` 领域模型，也不使用 Promise / `setTimeout` 表达持续 gameplay。

## Responsibilities

```text
Entity
  持久/运行时 gameplay 身份与状态
  actor-local inventory / mount / locomotion state 也属于对应 Entity

Behavior
  canEnter / canLeave / onTouch / onEnter / onLeave / onTick 等事件响应

RuntimeAction
  跨多个 WorldTick 持续存在的 gameplay 过程

WorldClock
  固定步长 gameplay 时间推进；只定义 clock sampling，不拥有角色速度

PresentationClock
  RAF 驱动的表现时间
```

RuntimeAction 与 Behavior 都只能通过 World Query + Command 读写 gameplay。Presentation 可以读取 World，但不能回写 gameplay。

`GlobalState` 只保存真正的 world-level 状态。某只 Bobby 的背包、载具关系、飞行状态等不能放进 GlobalState；它们必须跟随对应 Entity snapshot。

## Timing ownership

Clock 与 locomotion cadence 是两个概念：

```ts
runtime.timing = {
  worldHz: 60,
  presentationHz: 60,
};
```

`worldHz` / `presentationHz` 只控制两个 clock 如何采样。Entity 的时间参数集中在
`entities/movement/MovementTuning.ts`；各 Entity / RuntimeAction 读取自己的配置，Flight
等原版快速对象不会从 Bobby 普通移动配置隐式取值。

调整 `MOVEMENT.speed.cellMs` 控制快速格时长，`continuationCells` 控制未续按时的续行格数。
最后一格恢复角色的实际步速。Ice 使用入格运动的实际时长，缺少入格时长时才使用 Bobby 默认值。
割草机与驾驶者共享同一条运动时间线。
`MOVEMENT.shovel.durationMs` 同时决定单次清雪的等待时长和铲雪动画的时长。

`MOVEMENT.flight`、`MOVEMENT.cloud` 和 `MOVEMENT.leaf` 分别引用原版实测基准。
`MOVEMENT.windmill.rangeCells` 控制风车正前方的作用格数，云朵起步、逆风阻挡和风效绘制共用这个范围。
`MOVEMENT.fireball` 的帧时长和终止时间由它自己的整格时长折半得到。
`continuous()` 为逐格续行启用量化，`MOVEMENT.bean` 按生长时间累计。

Presentation 默认可以采用同样的持续时间来保持视觉同步，但 presentation override 不能反向改变 gameplay cadence。

重复分段的 WorldMotion 只能在固定 World tick 边界完成，每段独立向上取整会让误差随距离累积。配置为 `quantizeActionMotion: true` 的 RuntimeAction 必须结转舍入余量，并使用足够长的路径在 `30 / 60 / 120Hz` 下验证，总时长误差不超过一个 World tick。

所有 gameplay 持续时间使用毫秒语义，不把 `4 ticks`、`16 ticks` 之类采样数量散落到业务代码。这样未来调整 WorldClock 频率不会自动改变真实动作时长。

## RuntimeAction policy

Action 可以声明：

```ts
blocksInput?: boolean;
focus?: {
  entityIds: readonly EntityId[];
};
```

声明 `focus` 的 Action 必然阻止 controlled input。`inputBlocked` 是 active actions 的派生事实，不手工维护全局 BlockingCounter。Camera focus 是 gameplay policy；Camera tween 仍由 PresentationClock 负责。

自动移动不能再通过 `GlobalState.forced` 驱动某个默认 Bobby。Ice / Leaf / Fireball 等机制应由 RuntimeAction 明确持有 owner / target Entity，并产生对应 actor/entity 的 movement intent。

RuntimeAction 不得用 `commands.move()` 实现规则意义上的移动。需要经过 passage / collision /
onLeave / onEnter 的移动必须产生 semantic `MoveIntent`，再交回 World resolver。普通 mutation
继续走 `CommandQueue`；RuntimeAction 不提交宿主 effect intent。低层 `move` command 只用于
resolver 已经批准后的 transaction commit。

Bobby 的连续移动、出口续步和清雪后的重试共用一个按角色推进的 `bobby-movement`。

```text
Speed / Ice 中点 ────▶ 地面续行 ──▶ 格末按地形、方向和加速余量决定下一步
Whirlwind 中点 ──────▶ 起飞准备 ──▶ 抵达后按飞行方向逐格续行
Landing 抵达 ────────▶ 落地续步 ──▶ 按角色步速尝试前进一格
Portal 中点 ─────────▶ 切换出口 ──▶ 按入格时长尝试前进一格
Snow 清除 ───────────▶ 交还控制 ──▶ 下一拍按原方向和角色步速重试一格
Leaf / Cloud 抵达 ──▶ 结束地面续行 ─▶ 载体决定下一步并携带乘客
Mower 抵达 ─────────▶ 结束地面续行 ─▶ 等待驾驶输入，由 Bobby 携带割草机
Parking 抵达 ───────▶ 结束驾驶续行 ─▶ 车留停车格，Bobby 落在右侧一格
                                            │
                         每次只发出一个 MoveIntent
                                            ▼
                          World 裁决通行并推进 WorldMotion
```

Speed 与 Ice 在中点提出地面续行请求。Bobby 注册 `bobby-movement`，重复接触通过
`onRepeat` 更新入格节拍，保留同一次续行的加速余量、续按记录和量化误差。
WorldMotion 到达后由 `resolveGroundStep` 计算下一步。Speed 提供方向和加速余量，Ice 保持方向并在加速有效时
补满余量。普通滑冰继承入场速度。每步的 `mechanism` 描述出发格的动作，角色的
`speedBoost` 独立决定加速表现。规则依据见[原版运行时动画](../reference/runtime-animation.md)。

Whirlwind 在入格中点接管，清空地面续行和节拍余量。原入格运动继续到达终点，
此时 Bobby 清除加速表现，`flying` 同时决定通行、续行和姿势。
每段飞行直接等 WorldMotion 到达，再用 `MOVEMENT.flight` 计算下一格时长。
Landing 在中点开始下降，抵达时结束飞行并请求一次续步。该步以
`complete + intents` 交给 World 裁决，受阻时产生一次撞击，进入新地形时由新接触决定后续移动。

Portal 在中点提交重定位和出口续步。出口续步只占用下一次移动，Bobby 在发出请求前
取走这一步，保证下一次接触可以立即写入新的请求。若有地面续行，保留其加速余量、
续按和节拍误差，等出口运动完成后再计算下一步。独立的出口续步随移动结果结算。
通行和受阻规则见 [Portal](../extensions.md#portal)。

受阻时，原移动过程结算撞击反馈。持铲步行角色的 `shovel-snow` 负责计时、移除雪堆和补齐地面，
清雪当拍把原位置和方向交给 `bobby-movement`。后者从下一拍开始，确认角色仍在原位、持铲且未上车，
再提交一次普通步速的移动请求。World 按此时的目标格裁决通行。两个阶段连续锁定该角色的输入，
期间按下的方向由当前动作消费。原版时序见[运行时动画](../reference/runtime-animation.md)。

登上荷叶或云朵时，先结束该角色的 `bobby-movement`。平台的 `moving-entity`
负责下一步。等待乘客入格和发出携带请求都通过 `platformPassengers` 选取同格的地面角色，
飞过平台的角色由飞行过程继续驱动。停靠后由玩家操作离开。

- [荷叶](../reference/original-passage.md#登叶与续行)保存首步方向和计时。水流上已有等待中的过程时，
  `onRepeat` 沿用其 ID，从登叶时重新计时。首步尝试结束后由当前水流和漂流方向决定续行。
- [云朵](../reference/original-passage.md#6-cloud)在风向生效后起步，离开风区后可沿原方向移动，
  抵达同色停靠点时停止。登云方向只决定角色朝向。

驾驶[割草机](../reference/original-passage.md#3-mower)时，Bobby 的 `mountId` 是驾驶关系的唯一记录。
上车和停车均在抵达时更新驾驶关系，随即结束该角色的连续移动，清除加速余量与续按。
驾驶中由 `bobbyMovementPolicy` 提交割草机为随行对象，车与人同步经过加速板和冰面。
传送时 `relocateBobby` 将车和人一起移至出口。停车时先解除驾驶关系，只将角色移到右侧一格。

Entity 专属 RuntimeAction 与对应的 `EntityModule` 一起注册，World 内置动作提供通用的 `delay`。

### Locked input observation

`blocksInput` 表示 controlled input 不能直接推进 actor，但并不等于该输入对 gameplay 过程不可见。少数原版机制需要观察被锁住期间的玩家意图，例如 Speed 在全速段需要记住“是否按过同方向”。

因此 RuntimeAction 可以声明 `onIntent`：

```text
InputController → ControlBinding → 玩家 MoveIntent
  → GameplaySession 分出受阻的输入
  → RuntimeActionScheduler.observeIntentsWithEffects
  → RuntimeAction.onIntent
```

这个入口只允许 Action 更新自己的快照状态。真正的移动由后续 `update()` 发出意图，
在 `World.update()` 中与其他动作的意图合并裁决。

这样 InputController 不需要知道 Speed / Ice 等机关，RuntimeAction 也不需要反向读取键盘、摇杆或 DOM 状态。

## WorldTick phase barriers

```text
记录拍首的动作 ID
  ↓
推进 WorldMotion，逐个提交移动标记的命令
  ↓
拍首动作按整拍推进并提交命令 ───────────┐
  ↓                                  ├─ 收集两批移动意图
标记新建的动作按各自的剩余时间推进并共同提交 ┘
  ↓
整组裁决移动 → 回报每个动作的结果 → 提交结果命令
  ↓
Behavior.onTick 读取新状态并提交命令
```

例如一段 100ms 的运动已走过 30ms，本拍再推进 70ms。中点启动的动作本拍获得 50ms，
抵达时启动的动作获得 0ms，仍执行一次 `update()`。同一批动作读取相同的已提交世界。
两批动作的移动意图共用一个 `MovementTransaction`，因此可以相互检测参与者和目标格冲突。

`MovementRuntime` 按每段运动本拍实际走过的时间计算余量。`World` 从标记提交结果
`mutations.actionsStarted` 取得新 ID。`onRepeat` 保留原 ID，每拍只推进一次。
`RuntimeActionScheduler` 按 ID 顺序执行，跳过已取消和正在等结果的动作。
动作命令、移动意图裁决和 `onTick` 阶段新建的动作从下一拍开始推进。

世界进入终局时跳过后续阶段。若移动裁决触发终局，先回报本组移动结果，
再由 `World` 统一取消剩余动作并中断进行中的运动。

## WorldStep / multi-actor

外部控制统一转换成 `WorldIntentGroup`。一个 group 可以包含多只 actor 的 intent，并在一个 `MovementTransaction` 中解析和 commit。

因此：

- Engine 不存在唯一 Bobby 的 movement primitive；
- Arrow / WASD 等 input channel 可以绑定不同 actor；
- push / carry 等复合移动属于同一 transaction；
- UI 可以保留 primary Bobby 的便利视图，但 gameplay 真实状态以 EntityStore 为准。

## Snapshot / Undo

`WorldSnapshot` 保存 Entity、全局状态、动作、运动及其标记进度、角色生命周期和终局。
拍首动作 ID 和标记交接的时间只在一次 `World.update()` 内使用。
视觉补间、镜头补间和表现帧归表现层管理。

Undo 边界属于玩家发起的 semantic intent group，而不是 `forced: boolean`。后续由一个玩家输入触发的 Ice / Leaf 等连续 gameplay sequence 不应额外制造用户 Undo 点。Undo 恢复 gameplay 后丢弃当前 Presentation transition。

## Hard rules

1. Animation complete callback 不得推进 World。
2. RuntimeAction 不得直接修改 EntityStore；普通 mutation 走 CommandQueue，需要规则解析的 movement 必须走 semantic MoveIntent。
3. WorldClock pause 时任何普通 movement API 都不得绕过时钟推进 gameplay。
4. PresentationClock 可以在 gameplay pause 时继续运行。
5. Pure cosmetic animation 不进入 World state。
6. 跨时间且影响规则的过程必须成为可检查、可快照的 gameplay state，而不是隐藏 timer。
7. Actor-local state 不得通过 GlobalState 模拟；多 actor 时同一物品或载具能力不能串到另一只 actor。
8. Entity-specific cadence 不属于 `time/`；clock sampling 与 gameplay policy 必须分离。
9. WorldTick phase 之间必须 commit；后续 phase 不得继续读取前一 phase 的旧世界。
10. Locked controlled intent 可以被 RuntimeAction 观察，但 observation 只能修改 Action 自身 state，不能成为绕过 World resolver 的第二条 gameplay 写入通道。
