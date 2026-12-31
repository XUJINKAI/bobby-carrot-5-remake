import type { EntityId } from "../entity/EntityInstance.js";
import type { EntityPresence } from "../spatial/EntityPresence.js";
import type { EntityMotionRequest } from "./WorldStepResult.js";
import {
  WorldMotionStore,
  type WorldMotion,
  type WorldMotionId,
  type WorldMotionSnapshot,
  type MovementLifecycle,
  type MovementMarkerDefinition,
} from "./WorldMotion.js";

export type MovementMarker = string;

export interface MovementRuntimePlan {
  motionId: WorldMotionId;
  source: EntityPresence[];
  target: EntityPresence[];
  markers: MovementMarkerDefinition[];
  nextMarkerIndex: number;
}

export interface MovementRuntimeSnapshot {
  motions: WorldMotionSnapshot;
  plans: MovementRuntimePlan[];
}

export interface MovementAdvanceVisitor {
  progressed(motion: WorldMotion): void;
  marker(
    motion: WorldMotion,
    marker: MovementMarkerDefinition,
    remainingMs: number,
  ): void;
  completed(motion: WorldMotion): void;
}

export const DEFAULT_MOVEMENT_MARKERS: readonly MovementMarkerDefinition[] = [
  // 原版中点先结算来源格离开，再处理目标格交互。
  {
    id: "departed",
    progress: 0.5,
    dispatch: [{ scope: "source", hook: "onLeave" }],
  },
  {
    id: "interaction",
    progress: 0.5,
    dispatch: [{ scope: "target", hook: "onEnter" }],
  },
  {
    id: "arrived",
    progress: 1,
    dispatch: [{ scope: "target", hook: "onArrive" }],
  },
];

/** WorldClock 驱动的空间过程；只报告语义阶段，不执行 Entity Behavior。 */
export class MovementRuntime {
  readonly motions = new WorldMotionStore();
  private readonly plans = new Map<WorldMotionId, MovementRuntimePlan>();

  get running(): readonly WorldMotion[] {
    return this.motions.running;
  }

  /** 在写入 anchor 前检查最终请求。载体必须先于乘客启动，才能共享其时间线。 */
  validateStarts(requests: readonly EntityMotionRequest[]): void {
    const starting = new Set<EntityId>();
    const running = (id: EntityId) =>
      starting.has(id) || this.motions.forEntity(id)?.status === "running";
    for (const { entityId, cause, timingSourceEntityId } of requests) {
      if (running(entityId))
        throw new Error(`Entity ${entityId} 重复启动 WorldMotion`);
      if (cause.type === "carry" && !running(cause.carrierId))
        throw new Error(`乘客 ${entityId} 缺少载体运动 ${cause.carrierId}`);
      if (timingSourceEntityId !== undefined && !running(timingSourceEntityId))
        throw new Error(`Entity ${entityId} 缺少同步运动 ${timingSourceEntityId}`);
      starting.add(entityId);
    }
  }

  start(
    request: EntityMotionRequest,
    durationMs: number,
    lifecycle?: MovementLifecycle,
    initialProgress = 0,
  ): WorldMotion {
    const resolvedDurationMs = this.resolveDuration(request, durationMs);
    const resolvedInitialProgress = this.resolveInitialProgress(
      request,
      initialProgress,
    );
    const motion = this.motions.start({
      ...request,
      durationMs: resolvedDurationMs,
      initialProgress: resolvedInitialProgress,
    });
    this.plans.set(motion.id, {
      motionId: motion.id,
      source: lifecycle?.source.map(clonePresence) ?? [],
      target: lifecycle?.target.map(clonePresence) ?? [],
      markers: normalizeMarkers(lifecycle?.markers),
      nextMarkerIndex: 0,
    });
    return motion;
  }

  plan(motionId: WorldMotionId): Readonly<MovementRuntimePlan> | undefined {
    const plan = this.plans.get(motionId);
    return plan ? structuredClone(plan) : undefined;
  }

  advance(stepMs: number, visitor: MovementAdvanceVisitor): void {
    const safeStepMs = Math.max(0, Number.isFinite(stepMs) ? stepMs : 0);
    for (const id of this.motions.runningIds)
      this.advanceOne(id, safeStepMs, visitor);
  }

  interruptEntity(
    entityId: number,
    reason: string,
    progress?: number,
  ): WorldMotion | undefined {
    return this.motions.interruptEntity(entityId, reason, progress);
  }

  clearEntity(entityId: number): WorldMotion | undefined {
    const motion = this.motions.clearEntity(entityId);
    if (motion) this.plans.delete(motion.id);
    return motion;
  }

  snapshot(): MovementRuntimeSnapshot {
    return {
      motions: this.motions.snapshot(),
      plans: [...this.plans.values()]
        .sort((a, b) => a.motionId - b.motionId)
        .map((plan) => structuredClone(plan)),
    };
  }

  restore(snapshot: MovementRuntimeSnapshot): void {
    this.motions.restore(snapshot.motions);
    this.plans.clear();
    for (const source of snapshot.plans)
      this.plans.set(source.motionId, structuredClone(source));
  }

  private resolveDuration(
    request: EntityMotionRequest,
    durationMs: number,
  ): number {
    if (request.cause.type !== "carry") return durationMs;
    const carrier = this.motions.forEntity(request.cause.carrierId);
    if (!carrier || carrier.status !== "running")
      throw new Error(
        `Carry companion ${request.entityId} 缺少进行中的 carrier motion ${request.cause.carrierId}`,
      );
    return carrier.durationMs;
  }

  private resolveInitialProgress(
    request: EntityMotionRequest,
    initialProgress: number,
  ): number {
    if (request.cause.type !== "carry") return initialProgress;
    const carrier = this.motions.forEntity(request.cause.carrierId);
    if (!carrier || carrier.status !== "running")
      throw new Error(
        `Carry companion ${request.entityId} 缺少进行中的 carrier motion ${request.cause.carrierId}`,
      );
    return carrier.progress;
  }

  private advanceOne(
    motionId: WorldMotionId,
    stepMs: number,
    visitor: MovementAdvanceVisitor,
  ): void {
    const motion = this.motions.mutable(motionId);
    const plan = this.plans.get(motionId);
    if (!motion || !plan || motion.status !== "running") return;

    const initialElapsed = motion.elapsedMs;
    const targetElapsed =
      motion.durationMs === 0
        ? 0
        : Math.min(motion.durationMs, initialElapsed + stepMs);
    const targetProgress =
      motion.durationMs === 0 ? 1 : targetElapsed / motion.durationMs;

    while (plan.nextMarkerIndex < plan.markers.length) {
      const marker = plan.markers[plan.nextMarkerIndex]!;
      if (marker.progress > targetProgress) break;
      this.progressTo(motion, marker.progress, visitor);
      plan.nextMarkerIndex += 1;
      // 同一拍可以经过多个标记，每次只扣除从本拍起点到当前标记的耗时。
      const consumedMs = motion.elapsedMs - initialElapsed;
      visitor.marker(
        structuredClone(motion),
        structuredClone(marker),
        Math.max(0, stepMs - consumedMs),
      );
      if (
        !this.motions.mutable(motion.id) ||
        motion.status !== "running"
      ) {
        return;
      }
    }

    this.progressTo(motion, targetProgress, visitor);
    if (motion.progress < 1 || motion.status !== "running") return;
    const completed = this.motions.complete(motion.id) ?? structuredClone(motion);
    this.plans.delete(motion.id);
    visitor.completed(completed);
  }

  private progressTo(
    motion: WorldMotion,
    progress: number,
    visitor: MovementAdvanceVisitor,
  ): void {
    if (progress <= motion.progress) return;
    motion.progress = progress;
    motion.elapsedMs = motion.durationMs * progress;
    visitor.progressed(structuredClone(motion));
  }
}

function clonePresence(presence: EntityPresence): EntityPresence {
  return structuredClone(presence);
}

function normalizeMarkers(
  markers: readonly MovementMarkerDefinition[] | undefined,
): MovementMarkerDefinition[] {
  return (markers ?? DEFAULT_MOVEMENT_MARKERS)
    .map((marker, index) => ({
      marker: {
        ...structuredClone(marker),
        id: marker.id.trim() || `marker-${index}`,
        progress: clampProgress(marker.progress),
      },
      index,
    }))
    .sort((left, right) =>
      left.marker.progress === right.marker.progress
        ? left.index - right.index
        : left.marker.progress - right.marker.progress,
    )
    .map(({ marker }) => marker);
}

function clampProgress(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}
