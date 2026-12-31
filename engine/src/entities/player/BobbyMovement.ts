import type { Direction } from "@bobby/model";
import type {
  RuntimeActionDefinition,
  RuntimeActionSpec,
} from "../../world/action/RuntimeAction.js";
import type { BehaviorContext } from "../../world/behavior/Behavior.js";
import type { WorldCommandApi } from "../../world/behavior/CommandQueue.js";
import type { EntityId, EntityInstance } from "../../world/entity/EntityInstance.js";
import {
  MOVEMENT,
  resolveActionMovementCadenceMs,
} from "../movement/MovementTuning.js";
import { patchBobbySpeedBoost, readBobbySpeedBoost } from "./BobbyState.js";
import { resolveGroundStep, surfaceAt } from "./GroundMovement.js";

const BOBBY_MOVEMENT = "bobby-movement";

type BobbyMovementState = {
  direction: Direction;
  slideMs: number;
  delayMs: number;
  remaining: number;
  sameDirectionRequested: boolean;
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
  return {
    kind: BOBBY_MOVEMENT,
    ownerEntityId,
    blocksInput: true,
    state: {
      direction,
      slideMs,
      delayMs,
      remaining: 0,
      sameDirectionRequested: false,
      cadenceCarryMs: 0,
    } satisfies BobbyMovementState,
  };
}

function clearBoost(owner: Readonly<EntityInstance>, commands: WorldCommandApi): void {
  if (readBobbySpeedBoost(owner.state))
    commands.setState(owner.id, patchBobbySpeedBoost(owner.state, null));
}

export const bobbyMovementAction: RuntimeActionDefinition = {
  kind: BOBBY_MOVEMENT,

  onRepeat(state, incoming) {
    // 连续过格时只更新实际入格节拍，首格等待、续按与量化余量属于正在进行的过程。
    if (typeof incoming.slideMs === "number") state.slideMs = incoming.slideMs;
  },

  onIntent({ action, intent, query }) {
    if (
      intent.type !== "move" ||
      intent.cause.type !== "player-input" ||
      intent.actorId !== action.ownerEntityId
    )
      return;
    const owner = query.entity(intent.actorId);
    const boost = readBobbySpeedBoost(owner?.state);
    if (!owner || !boost) return;
    // 板上的输入不提前计入离板后的续按窗口。
    if (
      intent.direction === boost.direction &&
      surfaceAt(query, owner.anchor)?.kind !== "speed"
    )
      action.state.sameDirectionRequested = true;
    return "retry";
  },

  update({ action, time, query, commands }) {
    if (action.ownerEntityId === undefined) return "complete";
    const owner = query.entity(action.ownerEntityId);
    if (!owner) return "complete";
    if (query.motionForEntity(owner.id)?.status === "running") return "running";
    const state = action.state as BobbyMovementState;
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
      clearBoost(owner, commands);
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
    return {
      status: "running",
      intents: [{
        type: "move",
        actorId: owner.id,
        direction: step.direction,
        cause: {
          type: "forced",
          ...(step.iceId === undefined
            ? { mechanism: "speed" }
            : { mechanism: "ice", sourceEntityId: step.iceId }),
          ...(cadenceMs === undefined ? {} : { cadenceMs }),
        },
      }],
    };
  },

  onIntentResult({ action, result, query, commands }) {
    const ownerId = action.ownerEntityId;
    if (ownerId === undefined) return;
    if (result.moved) return;
    if (result.blocked && readBobbySpeedBoost(query.entity(ownerId)?.state))
      commands.emit({ type: "speed-impact", entityId: ownerId });
    commands.cancelAction(action.id);
  },

  onCancel({ action, reason, query, commands }) {
    if (reason === "owner-destroyed" || action.ownerEntityId === undefined) return;
    const owner = query.entity(action.ownerEntityId);
    if (owner) clearBoost(owner, commands);
  },
};
