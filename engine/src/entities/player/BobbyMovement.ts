import type { Direction } from "@bobby/model";
import type {
  RuntimeActionDefinition,
  RuntimeActionResult,
  RuntimeActionSpec,
} from "../../world/action/RuntimeAction.js";
import type { BehaviorContext } from "../../world/behavior/Behavior.js";
import type { EntityId } from "../../world/entity/EntityInstance.js";
import type { MoveCause } from "../../world/movement/WorldIntent.js";
import {
  MOVEMENT,
  resolveActionMovementCadenceMs,
} from "../movement/MovementTuning.js";
import {
  isBobbyFlying,
  patchBobbyFlight,
  patchBobbySpeedBoost,
  readBobbySpeedBoost,
} from "./BobbyState.js";
import { resolveGroundStep, surfaceAt } from "./GroundMovement.js";

const BOBBY_MOVEMENT = "bobby-movement";

type SurfaceRun = {
  kind: "surface";
  direction: Direction;
  slideMs: number;
  delayMs: number;
  remaining: number;
  sameDirectionRequested: boolean;
};

type GroundContinuation = SurfaceRun | {
  kind: "flight-landing";
  direction: Direction;
  sourceEntityId: EntityId;
};

type BobbyMovementState = {
  ground: GroundContinuation | null;
  cadenceCarryMs: number;
};

export function enterGroundSurface({
  actor, self, direction, movement, query, commands,
}: BehaviorContext): void {
  if (!direction || !query.entityHasFact(actor.id, "player")) return;
  const surface = surfaceAt(query, self.presence.cell);
  if (surface?.id !== self.entity.id) return;

  const duration = movement?.motion?.durationMs ?? 0;
  const cadence = movement?.cause.type === "forced" ? movement.cause.cadenceMs : undefined;
  const slideMs = duration || cadence || MOVEMENT.bobby.cellMs;
  // 零时长移动没有可等待的入场 motion，普通滑冰仍需经过首格的滑行间隔。
  const delayMs = surface.kind === "ice" && duration === 0 ? slideMs : 0;
  commands.startAction(createGroundMovement(actor.id, direction, slideMs, delayMs));
}

export function createGroundMovement(
  ownerEntityId: EntityId,
  direction: Direction,
  slideMs: number = MOVEMENT.bobby.cellMs,
  delayMs = 0,
): RuntimeActionSpec {
  return createBobbyMovement(ownerEntityId, {
    kind: "surface",
    direction,
    slideMs,
    delayMs,
    remaining: 0,
    sameDirectionRequested: false,
  });
}

/** 起飞时清空地面续行，空中移动由角色的 flying 状态驱动。 */
export function createBobbyMovement(
  ownerEntityId: EntityId,
  ground: GroundContinuation | null = null,
): RuntimeActionSpec {
  return {
    kind: BOBBY_MOVEMENT,
    ownerEntityId,
    blocksInput: true,
    state: { ground, cadenceCarryMs: 0 } satisfies BobbyMovementState,
  };
}

function move(
  actorId: EntityId,
  direction: Direction,
  cause: Extract<MoveCause, { type: "forced" }>,
  status: "running" | "complete" = "running",
): RuntimeActionResult {
  return {
    status,
    intents: [{ type: "move", actorId, direction, cause }],
  };
}

export const bobbyMovementAction: RuntimeActionDefinition = {
  kind: BOBBY_MOVEMENT,

  onRepeat(state, incoming) {
    const current = (state as BobbyMovementState).ground;
    const next = (incoming as BobbyMovementState).ground;
    // 连续过格只更新入格节拍。起飞、落地各自从新的节拍开始。
    if (current?.kind === "surface" && next?.kind === "surface")
      current.slideMs = next.slideMs;
    else Object.assign(state, incoming);
  },

  onIntent({ action, intent, query }) {
    if (
      intent.type !== "move" ||
      intent.cause.type !== "player-input" ||
      intent.actorId !== action.ownerEntityId
    )
      return;
    const ground = (action.state as BobbyMovementState).ground;
    if (ground?.kind !== "surface") return;
    const owner = query.entity(intent.actorId);
    const boost = readBobbySpeedBoost(owner?.state);
    if (!owner || !boost) return;
    // 板上的输入不提前计入离板后的续按窗口。
    if (
      intent.direction === boost.direction &&
      surfaceAt(query, owner.anchor)?.kind !== "speed"
    )
      ground.sameDirectionRequested = true;
    return "retry";
  },

  update({ action, time, query, commands }) {
    if (action.ownerEntityId === undefined) return "complete";
    const owner = query.entity(action.ownerEntityId);
    if (!owner) return "complete";
    if (query.motionForEntity(owner.id)?.status === "running") return "running";
    // WorldMotion 已经承担整格计时。抵达后只为下一格量化一次时长。
    if (isBobbyFlying(owner.state)) {
      if (!owner.direction) return "complete";
      return move(owner.id, owner.direction, {
        type: "forced",
        mechanism: "flight",
        cadenceMs: resolveActionMovementCadenceMs(action, MOVEMENT.flight, time.stepMs),
      });
    }
    const state = (action.state as BobbyMovementState).ground;
    if (!state) return "complete";
    if (state.kind === "flight-landing")
      return move(owner.id, state.direction, {
        type: "forced",
        mechanism: state.kind,
        sourceEntityId: state.sourceEntityId,
      }, "complete");

    if (state.delayMs > 0) {
      state.delayMs -= time.stepMs;
      if (state.delayMs > time.stepMs / 2) return "running";
      state.delayMs = 0;
    }

    const step = resolveGroundStep(
      surfaceAt(query, owner.anchor),
      state.direction,
      state.remaining,
      state.sameDirectionRequested,
    );
    if (!step) {
      if (readBobbySpeedBoost(owner.state))
        commands.setState(owner.id, patchBobbySpeedBoost(owner.state, null));
      return "complete";
    }

    state.direction = step.direction;
    state.remaining = step.remaining;
    state.sameDirectionRequested = false;
    if (step.boost || readBobbySpeedBoost(owner.state))
      commands.setState(owner.id, patchBobbySpeedBoost(owner.state, step.boost));

    const cadenceMs = step.boost?.phase === "full"
      ? resolveActionMovementCadenceMs(action, MOVEMENT.speed, time.stepMs)
      : step.boost ? undefined : state.slideMs;
    return move(owner.id, step.direction, {
      type: "forced",
      ...(step.iceId === undefined
        ? { mechanism: "speed" }
        : { mechanism: "ice", sourceEntityId: step.iceId }),
      ...(cadenceMs === undefined ? {} : { cadenceMs }),
    });
  },

  onIntentResult({ action, intent, result, query, commands }) {
    if (result.moved) return;
    const owner = query.entity(intent.actorId);
    const ground = (action.state as BobbyMovementState).ground;
    // 落地的最后一步由 Scheduler 结算完成，连续移动在失败时才需要显式取消。
    if (ground?.kind !== "flight-landing") commands.cancelAction(action.id);
    if (!owner || !result.blocked) return;
    const position = { entityId: owner.id, ...owner.anchor };
    if (isBobbyFlying(owner.state))
      commands.emit({ type: "flight-path-invalid", ...position, reason: result.passage.reason });
    else if (ground?.kind === "flight-landing")
      commands.emit({ type: "forced-movement-impact", ...position, data: { mechanism: ground.kind } });
    else if (readBobbySpeedBoost(owner.state))
      commands.emit({ type: "speed-impact", entityId: owner.id });
  },

  onCancel({ action, reason, query, commands }) {
    if (reason === "owner-destroyed" || action.ownerEntityId === undefined) return;
    const owner = query.entity(action.ownerEntityId);
    if (!owner) return;
    const state = patchBobbySpeedBoost(owner.state, null);
    if (isBobbyFlying(state) || state.flightTransition)
      commands.setState(owner.id, patchBobbyFlight(state, false));
    else if (readBobbySpeedBoost(owner.state))
      commands.setState(owner.id, state);
  },
};
