import type { JsonValue } from "@bobby/model";
import type { WorldTick } from "../../time/WorldClock.js";
import type { WorldCommandApi } from "../behavior/CommandQueue.js";
import type { WorldQueryApi } from "../behavior/WorldQueryApi.js";
import type { EntityId } from "../entity/EntityInstance.js";
import type { MoveIntent, WorldIntent } from "../movement/WorldIntent.js";
import type { MoveResult } from "../WorldTypes.js";

export type RuntimeActionId = number;
/** 按实例取消，或在提交时定位同一 owner 正在运行的唯一过程。 */
export type RuntimeActionTarget = RuntimeActionId | { ownerEntityId: EntityId; kind: string };
export type RuntimeActionState = Record<string, JsonValue>;

export interface RuntimeActionFocus {
  entityIds: readonly EntityId[];
}

/** 创建一个跨多个 WorldTick 持续存在的 gameplay 过程。 */
export interface RuntimeActionSpec {
  kind: string;
  ownerEntityId?: EntityId;
  /** 普通 gameplay lock；无需改变镜头。 */
  blocksInput?: boolean;
  /** 原版规则：Action 获取镜头焦点时，controlled input 必然同时被锁定。 */
  focus?: RuntimeActionFocus;
  state?: RuntimeActionState;
}

/** RuntimeAction 是 gameplay state，可进入 World snapshot；不是 Promise，也不是表现动画。 */
export interface RuntimeActionInstance extends RuntimeActionSpec {
  id: RuntimeActionId;
  state: RuntimeActionState;
}

export interface RuntimeActionContext {
  readonly action: RuntimeActionInstance;
  readonly time: WorldTick;
  readonly query: WorldQueryApi;
  readonly commands: WorldCommandApi;
}

/**
 * gameplay lock 期间的 controlled intent 仍可被 Action 观察，例如 Speed 逐格判断
 * 当前 full 格是否收到正确输入。这里只允许修改 Action 自己的 snapshot state。
 */
export interface RuntimeActionIntentContext {
  readonly action: RuntimeActionInstance;
  readonly intent: WorldIntent;
  readonly query: WorldQueryApi;
}

export interface RuntimeActionIntentResultContext {
  readonly action: RuntimeActionInstance;
  readonly intent: MoveIntent;
  readonly result: MoveResult;
  readonly query: WorldQueryApi;
  readonly commands: WorldCommandApi;
}

export type RuntimeActionCancelReason =
  | "requested"
  | "owner-destroyed"
  | "owner-inactive"
  | "world-finished";

export interface RuntimeActionCancelContext {
  readonly action: RuntimeActionInstance;
  readonly reason: RuntimeActionCancelReason;
  readonly query: WorldQueryApi;
  readonly commands: WorldCommandApi;
}

export interface RuntimeActionIntentRequest {
  actionId: RuntimeActionId;
  intent: MoveIntent;
}

/**
 * retry: gameplay 暂忙，本次 held input 可以在后续 WorldTick 继续尝试/观察。
 * consumed: gameplay 明确吞掉本次输入，同一 held direction 不应在 Action 结束后补执行。
 */
export type RuntimeActionInputDisposition = "retry" | "consumed";

export interface RuntimeActionIntentObservation {
  disposition: RuntimeActionInputDisposition;
  /** onIntent 是否改变了可快照的 Action gameplay state。 */
  stateChanged: boolean;
}

export type RuntimeActionStatus = "running" | "complete";

/**
 * Action 可以在 WorldTick 中请求 semantic MoveIntent；真正的 passage / collision /
 * enter-leave hooks 仍由 World resolver 执行，Action 不能用 commands.move 绕过规则。
 * complete 表示不再产生后续工作；若同时带 intents，Scheduler 会保留 Action，
 * 直到这些 intent 的权威 MoveResult 全部结算后再正常完成。
 */
export interface RuntimeActionUpdate {
  status: RuntimeActionStatus;
  intents?: MoveIntent[];
}

export type RuntimeActionResult = RuntimeActionStatus | RuntimeActionUpdate;

export interface RuntimeActionDefinition {
  kind: string;
  /** 声明后，同一 owner 的重复启动由运行中的过程接收。已进入结果结算的实例除外。 */
  onRepeat?(state: RuntimeActionState, incoming: Readonly<RuntimeActionState>): void;
  update(context: RuntimeActionContext): RuntimeActionResult | void;
  onIntent?(
    context: RuntimeActionIntentContext,
  ): RuntimeActionInputDisposition | void;
  /** World 完成裁决后回传权威结果；包括 complete 返回的最后一批 intent。 */
  onIntentResult?(context: RuntimeActionIntentResultContext): void;
  /** 仅显式取消时清理 owner-local gameplay state；正常 complete 不调用。 */
  onCancel?(context: RuntimeActionCancelContext): void;
}

export interface RuntimeActionSettlementSnapshot {
  actionId: RuntimeActionId;
  pendingResults: number;
}

export interface RuntimeActionSchedulerSnapshot {
  nextId: number;
  actions: RuntimeActionInstance[];
  /** 旧 snapshot 无此字段时等价于没有待结算 Action。 */
  settling?: RuntimeActionSettlementSnapshot[];
}
