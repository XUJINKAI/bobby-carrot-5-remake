import type { LevelMap } from "@bobby/model";
import type { FactRegistry } from "../fact/FactRegistry.js";
import type { MechanismRegistry } from "../mechanism/MechanismRegistry.js";
import type { WorldTick } from "../time/WorldClock.js";
import {
  createGlobalState,
  type GlobalState,
} from "./GlobalState.js";
import type { ActorPolicy } from "./actor/ActorPolicy.js";
import {
  ActorLifecycleStore,
  type ActorLifecycleSnapshot,
  type ActorLifecycleState,
} from "./actor/ActorLifecycle.js";
import { WorldLifecycle } from "./actor/WorldLifecycle.js";
import type {
  RuntimeActionId,
  RuntimeActionSchedulerSnapshot,
  RuntimeActionSpec,
} from "./action/RuntimeAction.js";
import type { RuntimeActionRegistry } from "./action/RuntimeActionRegistry.js";
import { RuntimeActionScheduler } from "./action/RuntimeActionScheduler.js";
import { BehaviorRuntime } from "./behavior/BehaviorRuntime.js";
import { TickIndex } from "./behavior/TickIndex.js";
import { CommandQueue } from "./behavior/CommandQueue.js";
import { WorldDeltaSequence } from "./delta/WorldDelta.js";
import type {
  MovementContext,
} from "./behavior/Behavior.js";
import type { BehaviorRegistry } from "./behavior/BehaviorRegistry.js";
import { WorldQueryApi } from "./behavior/WorldQueryApi.js";
import type { EntityDefinition } from "./entity/EntityDefinition.js";
import type { CellPosition, EntityId, EntityInstance } from "./entity/EntityInstance.js";
import type { EntityRegistry } from "./entity/EntityRegistry.js";
import {
  EntityStore,
  type EntityStoreSnapshot,
} from "./entity/EntityStore.js";
import { MovementTransaction } from "./movement/MovementTransaction.js";
import {
  MovementRuntime,
  type MovementRuntimeSnapshot,
} from "./movement/MovementRuntime.js";
import { WorldMovementResolver } from "./movement/WorldMovementResolver.js";
import type {
  MovementMarkerDefinition,
  WorldMotion,
} from "./movement/WorldMotion.js";
import { WorldOutcomeStore, type WorldOutcomeState } from "./outcome/WorldOutcome.js";
import { ReachResolver } from "./outcome/ReachResolver.js";
import type {
  MoveIntent,
  WorldIntent,
  WorldIntentGroup,
} from "./movement/WorldIntent.js";
import {
  emptyWorldStepResult,
  mergeWorldMutationSummary,
  mergeWorldStepResult,
  type EntityMotionRequest,
  type WorldStepResult,
} from "./movement/WorldStepResult.js";
import type { EntityPresence } from "./spatial/EntityPresence.js";
import { SpatialIndex } from "./spatial/SpatialIndex.js";
import { WorldCommitter, type WorldCommitResult } from "./WorldCommitter.js";
import { WorldInspector } from "./WorldInspector.js";
import { WorldRuleEvaluator } from "./WorldRuleEvaluator.js";
import type { GoalRegistry } from "./outcome/GoalRegistry.js";
import type {
  CellInspection,
  WinConditionState,
  WorldEvent,
} from "./WorldTypes.js";

interface ActionHandoff {
  ids: readonly RuntimeActionId[];
  stepMs: number;
}

export interface WorldSnapshot {
  entities: EntityStoreSnapshot;
  state: GlobalState;
  actions: RuntimeActionSchedulerSnapshot;
  movement: MovementRuntimeSnapshot;
  actors: ActorLifecycleSnapshot;
  outcome: WorldOutcomeState;
}

export interface WorldOptions {
  entities: EntityRegistry;
  behaviors: BehaviorRegistry;
  mechanisms: MechanismRegistry;
  actions: RuntimeActionRegistry;
  facts: FactRegistry;
  goals: GoalRegistry;
  actorPolicy?: ActorPolicy;
  /** Game 注入正式 gameplay cadence；省略时 World.step 保持同步测试语义。 */
  motionDurationMs?: number;
}

export class World {
  readonly width: number;
  readonly height: number;
  readonly entities: EntityStore;
  readonly spatial: SpatialIndex;
  readonly query: WorldQueryApi;
  readonly registry: EntityRegistry;
  readonly behaviors: BehaviorRegistry;
  readonly mechanisms: MechanismRegistry;
  readonly actions: RuntimeActionScheduler;
  readonly movement = new MovementRuntime();
  readonly actors = new ActorLifecycleStore();
  readonly outcome = new WorldOutcomeStore();
  readonly rules: LevelMap["rules"];
  state: GlobalState;
  private readonly deltaSequence = new WorldDeltaSequence();
  private readonly committer: WorldCommitter;
  private readonly ruleEvaluator: WorldRuleEvaluator;
  private readonly reachResolver: ReachResolver;
  private readonly behaviorRuntime: BehaviorRuntime;
  private readonly tickIndex: TickIndex;
  private readonly movementResolver: WorldMovementResolver;
  private readonly lifecycle: WorldLifecycle;
  private readonly inspector: WorldInspector;
  private readonly actorPolicy: ActorPolicy | undefined;
  private motionDurationMs: number;
  private currentWorldTick: number | null = null;

  constructor(level: LevelMap, options: WorldOptions) {
    this.width = level.width;
    this.height = level.height;
    this.rules = structuredClone(level.rules ?? {});
    this.registry = options.entities;
    this.behaviors = options.behaviors;
    this.mechanisms = options.mechanisms;
    this.actions = new RuntimeActionScheduler(options.actions);
    this.actorPolicy = options.actorPolicy;
    this.entities = new EntityStore(level.entities);
    this.spatial = new SpatialIndex(
      this.entities,
      this.registry,
      level.width,
      level.height,
      options.facts,
    );
    this.state = createGlobalState();
    this.tickIndex = new TickIndex(
      this.registry,
      this.behaviors,
      this.mechanisms,
      this.spatial,
    );
    this.query = new WorldQueryApi(
      this.entities,
      this.spatial,
      () => this.state,
      options.facts,
      this.movement.motions,
    );
    assertDistinctPlayerAnchors(this.query);
    this.inspector = new WorldInspector(this.entities, this.spatial);
    this.behaviorRuntime = new BehaviorRuntime(
      this.registry,
      this.behaviors,
      this.mechanisms,
      this.entities,
      this.query,
    );
    this.movementResolver = new WorldMovementResolver(
      this.entities,
      this.spatial,
      this.query,
      this.actions,
      this.movement,
      this.actors,
      this.outcome,
      this.behaviorRuntime,
      this.mechanisms.requirePassage(),
      this.mechanisms.requirePush(),
    );
    this.reachResolver = new ReachResolver(
      this.query,
      this.registry,
      this.behaviors,
      this.mechanisms,
    );
    this.committer = new WorldCommitter(
      this.entities,
      this.spatial,
      this.actions,
      this.query,
      this.movement,
      this.actors,
      this.outcome,
      () => this.state,
      this.deltaSequence,
    );
    this.ruleEvaluator = new WorldRuleEvaluator(
      this.rules,
      this.spatial,
      this.query,
      this.reachResolver,
      options.goals,
      this.mechanisms.requireMetrics(),
      () => this.state,
    );
    this.lifecycle = new WorldLifecycle(
      this.actors,
      this.outcome,
      this.movement,
      this.query,
      this.ruleEvaluator,
      () => this.state,
      this.deltaSequence,
      () => this.deltaClock(),
    );
    this.motionDurationMs = safeDuration(options.motionDurationMs ?? 0);
    this.initializeEntityBehaviors();
    this.lifecycle.initialize();
  }

  private initializeEntityBehaviors(): void {
    const queue = new CommandQueue();
    const entities = [...this.entities.all()].sort((left, right) =>
      left.id - right.id
    );
    for (const entity of entities) {
      const presence = this.spatial.presencesForEntity(entity.id)[0];
      if (presence) this.behaviorRuntime.initialize(entity, presence, queue);
    }
    this.committer.commit(queue, this.deltaClock());
  }

  get dead(): boolean {
    return this.outcome.state.phase === "lost";
  }

  get completed(): boolean {
    return this.outcome.state.phase === "won";
  }

  get winState(): WinConditionState | null {
    return this.ruleEvaluator.winState;
  }

  /** 由当前空间事实即时投影；不进入 GlobalState 或 Snapshot。 */
  get metrics(): Readonly<Record<string, number>> {
    return this.ruleEvaluator.derivedMetrics;
  }

  get inputBlocked(): boolean {
    return this.actions.inputBlocked || this.movement.motions.hasRunning;
  }

  isInputBlockedFor(actorId: EntityId): boolean {
    return (
      !this.actors.isActive(actorId) ||
      this.movement.motions.forEntity(actorId)?.status === "running" ||
      this.actions.isInputBlockedFor(actorId)
    );
  }

  actorLifecycle(actorId: EntityId): Readonly<ActorLifecycleState> {
    return this.actors.state(actorId);
  }

  get cameraTargets(): readonly EntityId[] {
    return this.actions.cameraTargets;
  }

  entity(id: EntityId): Readonly<EntityInstance> | undefined {
    return this.entities.get(id);
  }

  definition(id: EntityId): EntityDefinition {
    return this.registry.require(this.entities.require(id).type);
  }

  presencesAt(cell: CellPosition): readonly EntityPresence[] {
    return this.spatial.presencesAt(cell);
  }

  setMotionDurationMs(durationMs: number): void {
    this.motionDurationMs = safeDuration(durationMs);
  }

  startAction(spec: RuntimeActionSpec): RuntimeActionId {
    return this.actions.start(spec).id;
  }

  observeIntents(intents: readonly WorldIntent[]): void {
    this.actions.observeIntents(intents, this.query);
  }

  downActor(
    entityId: EntityId,
    reason = "An actor could not continue.",
  ): WorldStepResult {
    const queue = new CommandQueue();
    queue.downActor(entityId, reason);
    const result = emptyWorldStepResult();
    absorbCommit(result, this.committer.commit(queue, this.deltaClock()));
    this.lifecycle.settle(result, entityId);
    this.settleTerminalRuntime(result);
    return result;
  }

  /** 只提供 engine 能力；复活位置、距离与消耗由具体机制另行决定。 */
  reviveActor(entityId: EntityId): WorldStepResult {
    if (!this.outcome.playing) return emptyWorldStepResult();
    const queue = new CommandQueue();
    queue.reviveActor(entityId);
    const result = emptyWorldStepResult();
    absorbCommit(result, this.committer.commit(queue, this.deltaClock()));
    return result;
  }

  eliminateActor(
    entityId: EntityId,
    reason = "An actor was eliminated.",
  ): WorldStepResult {
    const queue = new CommandQueue();
    queue.eliminateActor(entityId, reason);
    const result = emptyWorldStepResult();
    absorbCommit(result, this.committer.commit(queue, this.deltaClock()));
    this.lifecycle.settle(result, entityId);
    this.settleTerminalRuntime(result);
    return result;
  }

  /** 兼容旧调用；新代码应消费 downActor 返回的完整 WorldStepResult。 */
  killActor(entityId: EntityId, reason?: string): WorldEvent[] {
    return this.downActor(entityId, reason).events;
  }

  clearTransientEffects(): void {
  }

  snapshot(): WorldSnapshot {
    return {
      entities: this.entities.snapshot(),
      state: structuredClone(this.state),
      actions: this.actions.snapshot(),
      movement: this.movement.snapshot(),
      actors: this.actors.snapshot(),
      outcome: this.outcome.state,
    };
  }

  restore(snapshot: WorldSnapshot): void {
    this.entities.restore(snapshot.entities);
    this.state = structuredClone(snapshot.state);
    this.actions.restore(snapshot.actions);
    this.movement.restore(snapshot.movement);
    this.actors.restore(snapshot.actors);
    this.outcome.restore(snapshot.outcome);
    this.spatial.rebuild();
  }

  inspect(x: number, y: number): CellInspection | null {
    return this.inspector.inspect({ x, y });
  }

  /**
   * World 的唯一 movement 入口。一个 group 可以同时包含多个 actor intent；
   * 所有成功 movement 与交互只在整组解析后统一 commit。
   */
  step(group: WorldIntentGroup): WorldStepResult {
    const result = this.resolveIntentGroup(group);
    this.settleTerminalRuntime(result);
    return result;
  }

  /** RuntimeAction 需要先收到本组权威结果，再统一清理终局运行时。 */
  private resolveIntentGroup(group: WorldIntentGroup): WorldStepResult {
    const result = emptyWorldStepResult();
    this.applyEffectIntents(group.intents, result);
    const transaction = new MovementTransaction();
    const moveIntents = group.intents.filter(
      (intent): intent is MoveIntent => intent.type === "move",
    );
    const moves = this.movementResolver.resolveGroup(moveIntents, transaction);
    if (moves.some((move, index) =>
      move.moved && moveIntents[index]!.cause.type === "player-input"
    ))
      transaction.commands.setGlobal("moves", this.state.moves + 1);

    this.movement.validateStarts(transaction.motions);
    const commit = this.committer.commit(transaction.commands, this.deltaClock());
    result.moves.push(...moves);
    absorbCommit(result, commit);
    this.startMotions(transaction.motions, result);
    this.lifecycle.settle(result);
    this.lifecycle.evaluateRules(result);

    return result;
  }

  update(time: WorldTick): WorldStepResult {
    const result = emptyWorldStepResult();
    if (time.stepMs <= 0 || !this.outcome.playing) return result;

    this.currentWorldTick = time.tick;
    try {
      this.state.elapsedMs += time.stepMs;
      this.advanceTick(time, result);
      this.settleTerminalRuntime(result);
      return result;
    } finally {
      this.currentWorldTick = null;
    }
  }

  private advanceTick(time: WorldTick, result: WorldStepResult): void {
    const existing = this.actions.activeIds;
    const handoffs = this.advanceMotions(time.stepMs, result);
    if (!this.outcome.playing) return;

    // 先提交拍首动作的命令。只有移动标记新建的动作可以在本拍接续。
    const actionQueue = new CommandQueue();
    const requests = this.actions.update(time, this.query, actionQueue, existing);
    this.commitTickPhase(actionQueue, result);
    if (!this.outcome.playing) return;

    if (handoffs.length > 0) {
      const queue = new CommandQueue();
      for (const { ids, stepMs } of handoffs) {
        const remaining = { tick: time.tick, stepMs };
        requests.push(...this.actions.update(remaining, this.query, queue, ids));
      }
      this.commitTickPhase(queue, result);
      if (!this.outcome.playing) return;
    }

    // 两批动作共用一次移动裁决，终局清理前仍要把结果交回动作。
    if (requests.length > 0) {
      const step = this.resolveIntentGroup({
        intents: requests.map((request) => request.intent),
        historyBoundary: false,
      });
      mergeWorldStepResult(result, step);
      const queue = new CommandQueue();
      this.actions.resolveIntentResults(requests, step.moves, this.query, queue);
      this.commitTickPhase(queue, result);
      if (!this.outcome.playing) return;
    }

    const tickQueue = new CommandQueue();
    for (const id of this.tickIndex.entityIds()) {
      const entity = this.entities.get(id);
      const presence = this.spatial.presencesForEntity(id)[0];
      if (entity && presence)
        this.behaviorRuntime.tick(entity, presence, tickQueue, time);
    }
    this.commitTickPhase(tickQueue, result);
  }

  private commitTickPhase(queue: CommandQueue, result: WorldStepResult): void {
    absorbCommit(result, this.committer.commit(queue, this.deltaClock()));
    this.lifecycle.settle(result);
    this.lifecycle.evaluateRules(result);
  }

  private startMotions(
    requests: readonly EntityMotionRequest[],
    result: WorldStepResult,
  ): void {
    const sourceDurations = new Map<EntityId, number>();
    for (const request of requests) {
      if (request.cause.type === "push") continue;
      sourceDurations.set(request.entityId, this.durationForMotion(request));
    }
    for (const request of requests) {
      const timingSource = request.timingSourceEntityId === undefined
        ? undefined
        : this.movement.motions.forEntity(request.timingSourceEntityId);
      // Push 从同一事务的推动者取得 cadence；接触续行则从已有 motion
      // 同时取得 cadence 与 progress，避免速度交接产生静止帧。
      const durationMs = timingSource?.durationMs ??
        (request.cause.type === "push"
          ? sourceDurations.get(request.cause.sourceEntityId) ??
            this.durationForMotion(request)
          : sourceDurations.get(request.entityId) ??
            this.durationForMotion(request));
      const timedRequest = timingSource && request.cause.type === "forced"
        ? {
            ...request,
            cause: { ...request.cause, cadenceMs: timingSource.durationMs },
          }
        : request;
      const motion = this.movement.start(
        timedRequest,
        durationMs,
        request.lifecycle,
        timingSource?.progress ?? 0,
      );
      result.motions.push(motion);
      result.deltas.push(
        this.deltaSequence.create(
          { type: "motion-started", motion },
          this.deltaClock(),
        ),
      );
    }
    this.advanceMotions(0, result);
  }

  private advanceMotions(stepMs: number, result: WorldStepResult): ActionHandoff[] {
    const handoffs: ActionHandoff[] = [];
    this.movement.advance(stepMs, {
      progressed: (motion) => {
        result.deltas.push(
          this.deltaSequence.create(
            { type: "motion-progressed", motion },
            this.deltaClock(),
          ),
        );
      },
      marker: (motion, marker, remainingMs) => {
        result.deltas.push(
          this.deltaSequence.create(
            { type: "motion-marker", motion, marker: marker.id },
            this.deltaClock(),
          ),
        );
        const ids = this.runMovementMarker(motion, marker, result);
        if (ids.length > 0) handoffs.push({ ids, stepMs: remainingMs });
      },
      completed: (motion) => {
        result.deltas.push(
          this.deltaSequence.create(
            { type: "motion-completed", motion },
            this.deltaClock(),
          ),
        );
        this.lifecycle.evaluateRules(result);
      },
    });
    return handoffs;
  }

  private runMovementMarker(
    motion: WorldMotion,
    marker: MovementMarkerDefinition,
    result: WorldStepResult,
  ): readonly RuntimeActionId[] {
    const plan = this.movement.plan(motion.id);
    const actor = this.entities.get(motion.entityId);
    if (!plan || !actor) return [];
    const queue = new CommandQueue();
    const movement: MovementContext = {
      from: motion.from,
      to: motion.to,
      cause: motion.cause,
      motion: {
        id: motion.id,
        marker: marker.id,
        progress: motion.progress,
        durationMs: motion.durationMs,
      },
    };

    for (const dispatch of marker.dispatch ?? []) {
      const presences =
        dispatch.scope === "source" ? plan.source : plan.target;
      for (const presence of presences)
        this.behaviorRuntime.runHook(
          dispatch.hook,
          presence,
          actor,
          motion.direction,
          queue,
          movement,
        );
    }
    const commit = this.committer.commit(queue, this.deltaClock());
    absorbCommit(result, commit);
    this.lifecycle.settle(result, motion.entityId);
    return commit.mutations.actionsStarted;
  }

  /** Terminal World 不再推进 gameplay；所有仍在运行的过程必须在同一结算点结束。 */
  private settleTerminalRuntime(result: WorldStepResult): void {
    if (this.outcome.playing) return;

    const cancellationQueue = new CommandQueue();
    for (const id of this.actions.activeIds)
      cancellationQueue.cancelAction(id, "world-finished");
    absorbCommit(
      result,
      this.committer.commit(cancellationQueue, this.deltaClock()),
    );

    for (const motion of this.movement.running) {
      const interrupted = this.movement.interruptEntity(
        motion.entityId,
        "world-finished",
        motion.progress,
      );
      if (!interrupted) continue;
      result.deltas.push(
        this.deltaSequence.create(
          { type: "motion-interrupted", motion: interrupted },
          this.deltaClock(),
        ),
      );
    }
  }

  private durationForMotion(request: EntityMotionRequest): number {
    if (
      request.cause.type === "forced" &&
      request.cause.cadenceMs !== undefined
    )
      return safeDuration(request.cause.cadenceMs);
    return this.actorPolicy?.movementDurationMs(
      this.entities.get(request.entityId)?.state,
    ) ?? this.motionDurationMs;
  }

  private applyEffectIntents(
    intents: readonly WorldIntent[],
    result: WorldStepResult,
  ): void {
    const states = new Map<EntityId, EntityInstance["state"]>();
    const queue = new CommandQueue();
    for (const intent of intents) {
      if (intent.type === "move") continue;
      if (intent.type === "commit-entity-replacement") {
        const matches = this.entities.all().filter(
          (entity) =>
            entity.type === intent.target.type &&
            entity.anchor.x === intent.target.x &&
            entity.anchor.y === intent.target.y,
        );
        if (matches.length !== 1) continue;
        const target = matches[0]!;
        queue.destroy(target.id);
        queue.spawn({
          type: intent.replacementType,
          x: target.anchor.x,
          y: target.anchor.y,
          ...(target.stackOrder === undefined
            ? {}
            : { stackOrder: target.stackOrder }),
        });
        queue.emit({
          type: "entity-replacement-committed",
          entityId: target.id,
          x: target.anchor.x,
          y: target.anchor.y,
          data: { replacementType: intent.replacementType },
        });
        continue;
      }
      const actor = this.entities.get(intent.actorId);
      if (!actor || !this.query.entityHasFact(actor.id, "player")) continue;
      const state = states.get(actor.id) ?? structuredClone(actor.state);
      const next = this.actorPolicy?.applyEffect(intent, actor, state, queue);
      if (next) states.set(actor.id, next);
    }
    for (const [entityId, state] of states) {
      if (state) queue.setState(entityId, state);
    }
    absorbCommit(result, this.committer.commit(queue, this.deltaClock()));
  }

  private deltaClock(): { worldTick: number | null; worldTimeMs: number } {
    return {
      worldTick: this.currentWorldTick,
      worldTimeMs: this.state.elapsedMs,
    };
  }

}

function assertDistinctPlayerAnchors(query: WorldQueryApi): void {
  const occupied = new Map<string, EntityId>();
  for (const player of query.entitiesWithFact("player")) {
    const key = `${player.anchor.x},${player.anchor.y}`;
    const existing = occupied.get(key);
    if (existing !== undefined) {
      throw new Error(
        `Player Entity #${existing} 与 #${player.id} 不能占据同一格 ${key}。`,
      );
    }
    occupied.set(key, player.id);
  }
}

function absorbCommit(target: WorldStepResult, commit: WorldCommitResult): void {
  target.events.push(...commit.events.map((event) => structuredClone(event)));
  target.deltas.push(...commit.deltas.map((delta) => structuredClone(delta)));
  mergeWorldMutationSummary(target.mutations, commit.mutations);
}

function safeDuration(value: number): number {
  return Math.max(0, Number.isFinite(value) ? value : 0);
}
