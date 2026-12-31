import type { Direction } from "@bobby/model";
import type { RuntimeActionScheduler } from "../action/RuntimeActionScheduler.js";
import type { ActorLifecycleStore } from "../actor/ActorLifecycle.js";
import type { BehaviorRuntime } from "../behavior/BehaviorRuntime.js";
import type { CommandQueue } from "../behavior/CommandQueue.js";
import type {
  MovementContext,
  PassageResult,
} from "../behavior/Behavior.js";
import type { WorldQueryApi } from "../behavior/WorldQueryApi.js";
import { readonlyView } from "../behavior/ReadonlyView.js";
import type {
  CellPosition,
  EntityId,
  EntityInstance,
} from "../entity/EntityInstance.js";
import type { EntityStore } from "../entity/EntityStore.js";
import type { MovementRuntime } from "./MovementRuntime.js";
import type { WorldOutcomeStore } from "../outcome/WorldOutcome.js";
import type { EntityPresence } from "../spatial/EntityPresence.js";
import type { SpatialIndex } from "../spatial/SpatialIndex.js";
import type { MoveResult } from "../WorldTypes.js";
import {
  createMovementPlan,
  type MovementPlan,
  type MovementPlanningContext,
} from "./MovementPlan.js";
import { MovementTransaction } from "./MovementTransaction.js";
import type { MoveIntent } from "./WorldIntent.js";
import type {
  PassagePipelineMechanism,
  PushCandidate,
  PushPipelineMechanism,
} from "./MovementPipeline.js";

interface PlannedMove {
  plan: MovementPlan;
  pushed: PushCandidate | null;
  participants: { entityId: EntityId; to: CellPosition }[];
}

/** 一次 semantic move 的通用 planning、passage 与原子提交裁决。 */
export class WorldMovementResolver {
  constructor(
    private readonly entities: EntityStore,
    private readonly spatial: SpatialIndex,
    private readonly query: WorldQueryApi,
    private readonly actions: RuntimeActionScheduler,
    private readonly movement: MovementRuntime,
    private readonly actors: ActorLifecycleStore,
    private readonly outcome: WorldOutcomeStore,
    private readonly behaviorRuntime: BehaviorRuntime,
    private readonly passage: PassagePipelineMechanism,
    private readonly push: PushPipelineMechanism,
  ) {}

  /** 先确定整组位移归属。即使移动失败，onTouch 也可能启动新的 gameplay 过程。 */
  resolveGroup(
    intents: readonly MoveIntent[],
    group: MovementTransaction,
  ): MoveResult[] {
    for (const motion of this.movement.running)
      group.reserveDestination(motion.entityId, motion.to);
    const repeated = duplicates(intents.map((intent) => intent.actorId));
    const requests = intents.map((intent) =>
      this.prepare(intent, repeated.has(intent.actorId), group),
    );
    const conflicts = duplicates(requests.flatMap((request) =>
      "plan" in request ? request.participants.map((member) => member.entityId) : [],
    ));
    for (const id of repeated) conflicts.add(id);

    // 同一计划中的载体与乘客可以共享目标格。冲突计划不占用独立计划的目的格。
    const eligible = requests.map((request) => {
      if (!("plan" in request)) return request;
      const { plan, participants } = request;
      if (participants.some((member) => conflicts.has(member.entityId)))
        return blockedResult(plan.actorId, plan.from, plan.to, plan.direction, "participant-conflict");
      for (const member of participants)
        group.reserveDestination(plan.actorId, member.to);
      return request;
    });
    return eligible.map((request) => {
      if (!("plan" in request)) return request;
      const { plan, participants, pushed } = request;
      if (participants.some((member) => !group.canReserveDestination(plan.actorId, member.to)))
        return blockedResult(plan.actorId, plan.from, plan.to, plan.direction, "destination-conflict");
      if (plan.passage === "unrestricted")
        return this.commitMovementPlan(plan, group);
      return this.resolveStandardPassage(plan, pushed, group);
    });
  }

  private prepare(
    intent: MoveIntent,
    repeated: boolean,
    group: MovementTransaction,
  ): PlannedMove | MoveResult {
    const actor = this.entities.get(intent.actorId);
    const missingFrom = actor?.anchor ?? { x: -1, y: -1 };
    if (!actor)
      return blockedResult(
        intent.actorId,
        missingFrom,
        missingFrom,
        intent.direction,
        "missing-actor",
      );

    const from = { ...actor.anchor };
    const to = addDirection(from, intent.direction);
    const unavailable = repeated
      ? "participant-conflict"
      : this.unavailableReason(actor, intent, to);
    if (unavailable)
      return blockedResult(
        actor.id,
        from,
        to,
        intent.direction,
        unavailable,
      );

    const sourceStack = [...this.query.presencesAt(from)].reverse();
    const targetStack = [...this.query.presencesAt(to)].reverse();
    const planningContext: MovementPlanningContext = {
      actor: readonlyView(actor),
      query: this.query,
      direction: intent.direction,
      from: readonlyView(from),
      to: readonlyView(to),
      cause: readonlyView(intent.cause),
      source: readonlyView(sourceStack),
      target: readonlyView(targetStack),
    };
    const plan = createMovementPlan(
      planningContext,
      this.behaviorRuntime.resolveForMovement(actor).map((behavior) =>
        behavior.planMovement?.(planningContext),
      ),
    );
    // 先排除已被在途运动占用的计划，避免其同伴或推动物提前占用其它空格。
    const reason = this.validatePlan(plan, group);
    if (reason)
      return blockedResult(actor.id, from, to, intent.direction, reason);
    const pushed = plan.passage === "standard"
      ? this.push.propose(actor.id, to, intent.direction, plan.contacts.target)
      : null;
    const participants = [{ entityId: actor.id, to }, ...plan.companions];
    if (pushed) {
      if (this.movement.motions.forEntity(pushed.entityId)?.status === "running")
        return blockedResult(actor.id, from, to, intent.direction, "push-busy");
      if (!group.canReserveDestination(actor.id, pushed.to))
        return blockedResult(actor.id, from, to, intent.direction, "destination-conflict");
      participants.push(pushed);
    }
    return { plan, pushed, participants };
  }

  private unavailableReason(
    actor: EntityInstance,
    intent: MoveIntent,
    to: CellPosition,
  ): string | null {
    if (!this.outcome.playing) return "world-finished";
    if (!this.actors.isActive(actor.id)) return "actor-inactive";
    if (
      intent.cause.type === "player-input" &&
      this.actions.isInputBlockedFor(actor.id)
    )
      return "actor-busy";
    if (this.movement.motions.forEntity(actor.id)?.status === "running")
      return "actor-busy";
    return this.spatial.inBounds(to) ? null : "void";
  }

  private resolveStandardPassage(
    plan: MovementPlan,
    pushed: PushCandidate | null,
    group: MovementTransaction,
  ): MoveResult {
    const actor = this.entities.require(plan.actorId);
    const { source: sourceStack, target: targetStack } = plan.contacts;
    const movement: MovementContext = { from: plan.from, to: plan.to, cause: plan.cause };
    const local = new MovementTransaction();
    const leave = this.runPassage(
      sourceStack,
      actor,
      plan.direction,
      local,
      "canLeave",
      movement,
    );
    if (!leave.passable)
      return blockedResult(
        actor.id,
        plan.from,
        plan.to,
        plan.direction,
        leave.reason ?? "leave-blocked",
      );

    if (pushed && !this.canOccupy(pushed.to, pushed.entityId, group)) {
      this.runTouch(targetStack, actor, plan.direction, group.commands, movement);
      return blockedResult(
        actor.id,
        plan.from,
        plan.to,
        plan.direction,
        "push-blocked",
      );
    }

    if (!plan.allowUnwalkable && !this.passage.isWalkable(targetStack)) {
      this.runTouch(targetStack, actor, plan.direction, group.commands, movement);
      return blockedResult(
        actor.id,
        plan.from,
        plan.to,
        plan.direction,
        "void",
      );
    }

    const ignoredEntity = pushed?.entityId ?? null;
    const resolution = this.resolveEntry(
      targetStack,
      actor,
      plan.direction,
      local,
      movement,
      ignoredEntity,
    );
    if (!resolution.passable) {
      this.runTouch(targetStack, actor, plan.direction, group.commands, movement);
      return blockedResult(
        actor.id,
        plan.from,
        plan.to,
        plan.direction,
        resolution.reason ?? "blocked",
      );
    }

    const enter = this.runPassage(
      targetStack,
      actor,
      plan.direction,
      local,
      "canEnter",
      movement,
      ignoredEntity,
    );
    if (!enter.passable) {
      this.runTouch(targetStack, actor, plan.direction, group.commands, movement);
      return blockedResult(
        actor.id,
        plan.from,
        plan.to,
        plan.direction,
        enter.reason ?? "blocked",
      );
    }
    if (pushed)
      local.move(
        pushed.entityId,
        pushed.from,
        pushed.to,
        plan.direction,
        { type: "push", sourceEntityId: actor.id },
        false,
      );
    if (pushed)
      plan.lifecycle.target = plan.lifecycle.target.filter(
        (presence) => presence.entityId !== pushed.entityId,
      );
    return this.commitMovementPlan(plan, group, local);
  }

  private validatePlan(
    plan: MovementPlan,
    group: MovementTransaction,
  ): string | null {
    if (
      this.query.entityHasFact(plan.actorId, "player") &&
      this.stackHasPlayer(plan.contacts.target, plan.actorId)
    )
      return "player-occupied";
    if (!group.canReserveDestination(plan.actorId, plan.to))
      return "destination-conflict";
    if (
      plan.timingSourceEntityId !== undefined &&
      this.movement.motions.forEntity(plan.timingSourceEntityId)?.status !==
        "running"
    )
      return "timing-source-unavailable";
    for (const companion of plan.companions) {
      const entity = this.entities.get(companion.entityId);
      if (!entity) return "missing-companion";
      if (!this.actors.isActive(entity.id)) return "companion-inactive";
      if (!this.spatial.inBounds(companion.to)) return "companion-out-of-bounds";
      if (
        this.query.entityHasFact(entity.id, "player") &&
        this.playerOccupies(companion.to, entity.id)
      )
        return "player-occupied";
      if (this.movement.motions.forEntity(entity.id)?.status === "running")
        return "companion-busy";
      if (!group.canReserveDestination(plan.actorId, companion.to))
        return "destination-conflict";
    }
    return null;
  }

  private playerOccupies(cell: CellPosition, movingEntityId: EntityId): boolean {
    return this.stackHasPlayer(this.query.presencesAt(cell), movingEntityId);
  }

  private stackHasPlayer(
    stack: readonly EntityPresence[],
    movingEntityId: EntityId,
  ): boolean {
    return stack.some(
      (presence) =>
        presence.entityId !== movingEntityId &&
        presence.facts.includes("player"),
    );
  }

  private commitMovementPlan(
    plan: MovementPlan,
    group: MovementTransaction,
    local = new MovementTransaction(),
  ): MoveResult {
    local.move(
      plan.actorId,
      plan.from,
      plan.to,
      plan.direction,
      plan.cause,
      plan.updateDirection,
      plan.lifecycle,
      plan.timingSourceEntityId,
    );
    for (const companion of plan.companions) {
      const entity = this.entities.require(companion.entityId);
      local.move(
        entity.id,
        entity.anchor,
        companion.to,
        plan.direction,
        companion.cause,
        companion.updateDirection ?? false,
        companion.lifecycle,
      );
    }
    group.absorb(local);
    return movedResult(plan, plan.passage === "standard" ? "passable" : plan.reason);
  }

  private canOccupy(
    cell: CellPosition,
    movingEntityId: EntityId,
    transaction?: MovementTransaction,
  ): boolean {
    if (!this.spatial.inBounds(cell) || !this.hasWalkable(cell)) return false;
    return !this.query.presencesAt(cell).some(
      (presence) =>
        presence.entityId !== movingEntityId &&
        !transaction?.isEntryAllowed(presence.entityId) &&
        (this.passage.isBlocking(presence) ||
          this.push.isPushable(presence)),
    );
  }

  private hasWalkable(cell: CellPosition): boolean {
    return this.passage.isWalkable(this.query.presencesAt(cell));
  }

  private resolveEntry(
    stack: readonly EntityPresence[],
    actor: EntityInstance,
    direction: Direction,
    transaction: MovementTransaction,
    movement: MovementContext,
    ignoredEntity: EntityId | null,
  ): PassageResult {
    for (const presence of stack) {
      if (
        presence.entityId === actor.id ||
        presence.entityId === ignoredEntity
      )
        continue;
      const entity = this.entities.require(presence.entityId);
      for (const behavior of this.behaviorRuntime.resolve(entity)) {
        const result = behavior.resolveEntry?.(
          this.behaviorRuntime.context(
            actor,
            presence,
            entity,
            direction,
            transaction.commands,
            movement,
          ),
        );
        if (!result) continue;
        if (result.result === "blocked")
          return {
            passable: false,
            ...(result.reason ? { reason: result.reason } : {}),
          };
        if (result.result === "pass" || result.result === "clear-and-pass")
          transaction.allowEntryFor(presence.entityId);
      }
    }
    return { passable: true };
  }

  private runPassage(
    stack: readonly EntityPresence[],
    actor: EntityInstance,
    direction: Direction,
    transaction: MovementTransaction,
    hook: "canEnter" | "canLeave",
    movement: MovementContext,
    ignoredEntity: EntityId | null = null,
  ): PassageResult {
    for (const presence of stack) {
      if (
        presence.entityId === actor.id ||
        presence.entityId === ignoredEntity ||
        (hook === "canEnter" && transaction.isEntryAllowed(presence.entityId))
      )
        continue;
      const entity = this.entities.require(presence.entityId);
      let explicitPass = false;
      for (const behavior of this.behaviorRuntime.resolve(entity)) {
        const result = behavior[hook]?.(
          this.behaviorRuntime.context(
            actor,
            presence,
            entity,
            direction,
            transaction.commands,
            movement,
          ),
        );
        if (result?.passable === false) return result;
        if (result?.passable === true) explicitPass = true;
      }
      if (!explicitPass && this.passage.isBlocking(presence))
        return { passable: false, reason: `blocking:${entity.type}` };
    }
    return { passable: true };
  }

  private runTouch(
    stack: readonly EntityPresence[],
    actor: EntityInstance,
    direction: Direction,
    queue: CommandQueue,
    movement: MovementContext,
  ): void {
    for (const presence of stack) {
      if (presence.entityId === actor.id) continue;
      this.behaviorRuntime.runHook(
        "onTouch",
        presence,
        actor,
        direction,
        queue,
        movement,
      );
    }
  }
}

function duplicates(ids: readonly EntityId[]): Set<EntityId> {
  const seen = new Set<EntityId>();
  const repeated = new Set<EntityId>();
  for (const id of ids) {
    if (seen.has(id)) repeated.add(id);
    seen.add(id);
  }
  return repeated;
}

function addDirection(
  cell: CellPosition,
  direction: Direction,
): CellPosition {
  if (direction === "up") return { x: cell.x, y: cell.y - 1 };
  if (direction === "down") return { x: cell.x, y: cell.y + 1 };
  if (direction === "left") return { x: cell.x - 1, y: cell.y };
  return { x: cell.x + 1, y: cell.y };
}

function blockedResult(
  actorId: EntityId,
  from: CellPosition,
  to: CellPosition,
  direction: Direction,
  reason: string,
): MoveResult {
  return {
    actorId,
    moved: false,
    // 同一参与者收到多次位移请求时，尚未尝试通行。表现与机关只响应实际受阻。
    blocked: reason !== "participant-conflict",
    from,
    to,
    direction,
    passage: { reason, confidence: "rule" },
    events: [],
  };
}

function movedResult(plan: MovementPlan, reason: string): MoveResult {
  return {
    actorId: plan.actorId,
    moved: true,
    from: plan.from,
    to: plan.to,
    direction: plan.direction,
    passage: { reason, confidence: "rule" },
    events: [],
  };
}
