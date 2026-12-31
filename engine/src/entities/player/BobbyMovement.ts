import { MapEntityTypeId, type Direction } from "@bobby/model";
import type {
  RuntimeActionDefinition,
  RuntimeActionResult,
  RuntimeActionSpec,
} from "../../world/action/RuntimeAction.js";
import type { Behavior, BehaviorContext } from "../../world/behavior/Behavior.js";
import type { WorldCommandApi } from "../../world/behavior/CommandQueue.js";
import type { CellPosition, EntityId } from "../../world/entity/EntityInstance.js";
import type { MoveCause } from "../../world/movement/WorldIntent.js";
import {
  MOVEMENT,
  resolveActionMovementCadenceMs,
} from "../movement/MovementTuning.js";
import {
  drivenMower,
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

type ExitStep = {
  kind: "flight-landing" | "portal";
  direction: Direction;
  sourceEntityId: EntityId;
  cadenceMs?: number;
};

type BobbyMovementState = {
  ground: SurfaceRun | null;
  exit: ExitStep | null;
  cadenceCarryMs: number;
};

export const bobbyMovementPolicy: Behavior = {
  id: "bobby-movement-policy",
  planMovement(context) {
    const { actor, query, to, target } = context;
    if (isBobbyFlying(actor.state))
      return {
        passage: "unrestricted",
        lifecycle: {
          source: [],
          target: target.filter((presence) =>
            query.entity(presence.entityId)?.type === MapEntityTypeId.LANDING,
          ),
        },
        reason: "airborne-passage",
      };

    const mower = drivenMower(actor.state, query);
    if (!mower) return;
    return {
      // Mower 的重量与机关交互读取完整栈；普通 Bobby 仍使用默认接触栈。
      contacts: {
        source: [...query.allPresencesAt(context.from)].reverse(),
        target: [...query.allPresencesAt(to)].reverse(),
      },
      companions: [
        {
          entityId: mower.id,
          to,
          cause: { type: "carry", carrierId: actor.id },
          updateDirection: true,
        },
      ],
    };
  },
};

/** 传送会截断行驶中的 motion，驾驶者和随行载具从同一位置续步。 */
export function relocateBobby(
  { actor, query, commands }: BehaviorContext,
  target: CellPosition,
): void {
  const mower = drivenMower(actor.state, query);
  commands.relocate(actor.id, target.x, target.y);
  if (mower) commands.relocate(mower.id, target.x, target.y);
}

export function stopBobbyMovement(commands: WorldCommandApi, ownerEntityId: EntityId): void {
  commands.cancelAction({ ownerEntityId, kind: BOBBY_MOVEMENT });
}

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
  request: SurfaceRun | ExitStep | null = null,
): RuntimeActionSpec {
  return {
    kind: BOBBY_MOVEMENT,
    ownerEntityId,
    blocksInput: true,
    state: {
      ground: request?.kind === "surface" ? request : null,
      exit: request?.kind === "surface" ? null : request,
      cadenceCarryMs: 0,
    } satisfies BobbyMovementState,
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
    const current = state as BobbyMovementState;
    const next = incoming as BobbyMovementState;
    // 出口只指定下一步，保留地面过程的加速余量、续按和计时误差。
    if (next.exit) current.exit = next.exit;
    else if (next.ground) {
      if (current.ground) current.ground.slideMs = next.ground.slideMs;
      else current.ground = next.ground;
    } else Object.assign(current, next);
  },

  onIntent({ action, intent, query }) {
    if (
      intent.type !== "move" ||
      intent.cause.type !== "player-input" ||
      intent.actorId !== action.ownerEntityId
    )
      return;
    const ground = (action.state as BobbyMovementState).ground;
    if (!ground) return;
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
    const movement = action.state as BobbyMovementState;
    const { ground: state, exit } = movement;
    if (exit) {
      // 零时长移动可能在本次裁决内触发下一次交接，先消费当前请求。
      movement.exit = null;
      return move(owner.id, exit.direction, {
        type: "forced",
        mechanism: exit.kind,
        sourceEntityId: exit.sourceEntityId,
        ...(exit.cadenceMs ? { cadenceMs: exit.cadenceMs } : {}),
      }, state ? "running" : "complete");
    }
    if (!state) return "complete";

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
    // 单步请求由 Scheduler 结算，只有仍在续行的过程需要取消。
    if (action.state.ground || isBobbyFlying(owner?.state)) commands.cancelAction(action.id);
    if (!owner || !result.blocked || intent.cause.type !== "forced") return;
    // 出口续步会继承加速，地面撞击取决于受阻时的角色状态。
    const { mechanism } = intent.cause;
    const position = { entityId: owner.id, ...owner.anchor };
    if (mechanism === "flight")
      commands.emit({ type: "flight-path-invalid", ...position, reason: result.passage.reason });
    else if (mechanism === "flight-landing")
      commands.emit({ type: "forced-movement-impact", ...position, data: { mechanism } });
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
