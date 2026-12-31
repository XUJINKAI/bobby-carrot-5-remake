import { MapEntityTypeId, type Direction } from "@bobby/model";
import type {
  RuntimeActionDefinition,
  RuntimeActionSpec,
} from "../../world/action/RuntimeAction.js";
import type {
  BehaviorContext,
  EntityBehaviorContext,
} from "../../world/behavior/Behavior.js";
import type { WorldCommandApi } from "../../world/behavior/CommandQueue.js";
import type { WorldQueryApi } from "../../world/behavior/WorldQueryApi.js";
import type {
  CellPosition,
  EntityId,
  EntityInstance,
} from "../../world/entity/EntityInstance.js";
import {
  ICE_MOVEMENT,
  resolveActionMovementCadenceMs,
  SPEED_MOVEMENT,
} from "../movement/MovementCadence.js";
import {
  patchBobbySpeedBoost,
  readBobbySpeedBoost,
  type BobbySpeedBoostState,
} from "../player/BobbyState.js";

const SURFACE_RUN = "surface-run";
export const DEFAULT_SPEED_CONTINUATION_CELLS = 3;

type SurfaceRunState = {
  direction: Direction;
  slideMs: number;
  delayMs: number;
  remaining: number;
  sameDirectionRequested: boolean;
  cadenceCarryMs: number;
};

type Surface =
  | { kind: "speed"; id: EntityId; direction: Direction }
  | { kind: "ice"; id: EntityId };

function surfaceAt(query: WorldQueryApi, cell: CellPosition): Surface | null {
  // 同格有多个接触层时，只由最上面的移动地形启动或接管。
  for (const presence of [...query.presencesAt(cell)].reverse()) {
    const entity = query.entity(presence.entityId);
    if (entity?.type === MapEntityTypeId.SPEED)
      return { kind: "speed", id: entity.id, direction: entity.direction ?? "right" };
    if (entity?.type === MapEntityTypeId.ICE)
      return { kind: "ice", id: entity.id };
  }
  return null;
}

export function startOnSpeed({ self, query, commands }: EntityBehaviorContext): void {
  const surface = surfaceAt(query, self.presence.cell);
  if (surface?.kind !== "speed" || surface.id !== self.entity.id) return;
  const actors = query.presencesAt(self.presence.cell)
    .filter((presence) => presence.facts.includes("player"))
    .map((presence) => presence.entityId)
    .sort((left, right) => left - right);
  for (const actorId of actors)
    commands.startAction(createRun(actorId, surface.direction));
}

export function enterRunSurface({
  actor, self, direction, movement, query, commands,
}: BehaviorContext): void {
  if (!direction || !query.entityHasFact(actor.id, "player")) return;
  // 中点只负责首次交接。连续经过的地形由同一 Action 在格末读取。
  if (query.hasRunningAction(actor.id, SURFACE_RUN)) return;
  const surface = surfaceAt(query, self.presence.cell);
  if (surface?.id !== self.entity.id) return;

  const duration = movement?.motion?.durationMs ?? 0;
  const cadence = movement?.cause.type === "forced" ? movement.cause.cadenceMs : undefined;
  const slideMs = duration || cadence || ICE_MOVEMENT.normalCellMs;
  // 零时长移动没有可等待的入场 motion，普通滑冰仍需经过首格的滑行间隔。
  const delayMs = surface.kind === "ice" && duration === 0 ? slideMs : 0;
  commands.startAction(createRun(actor.id, direction, slideMs, delayMs));
}

function createRun(
  ownerEntityId: EntityId,
  direction: Direction,
  slideMs: number = ICE_MOVEMENT.normalCellMs,
  delayMs = 0,
): RuntimeActionSpec {
  return {
    kind: SURFACE_RUN,
    ownerEntityId,
    blocksInput: true,
    state: {
      direction,
      slideMs,
      delayMs,
      remaining: 0,
      sameDirectionRequested: false,
      cadenceCarryMs: 0,
    } satisfies SurfaceRunState,
  };
}

interface SurfaceStep {
  direction: Direction;
  remaining: number;
  boost: BobbySpeedBoostState | null;
  iceId?: EntityId;
}

/** 速度余量决定步速，出发格决定滑行姿势。原版依据见 docs/reference/runtime-animation.md。 */
function nextStep(
  surface: Surface | null,
  direction: Direction,
  remaining: number,
  sameDirectionRequested: boolean,
): SurfaceStep | null {
  const belt = surface?.kind === "speed";
  const ice = surface?.kind === "ice";
  const available = belt || sameDirectionRequested
    ? DEFAULT_SPEED_CONTINUATION_CELLS
    : remaining;
  if (!available && !ice) return null;
  const heading = belt ? surface.direction : direction;
  const nextRemaining = ice && available > 0
    ? DEFAULT_SPEED_CONTINUATION_CELLS
    : Math.max(0, available - 1);
  return {
    direction: heading,
    remaining: nextRemaining,
    boost: available > 0
      ? { direction: heading, phase: nextRemaining > 0 ? "full" : "normal" }
      : null,
    ...(ice ? { iceId: surface.id } : {}),
  };
}

function clearBoost(owner: Readonly<EntityInstance>, commands: WorldCommandApi): void {
  if (readBobbySpeedBoost(owner.state))
    commands.setState(owner.id, patchBobbySpeedBoost(owner.state, null));
}

export const surfaceRunAction: RuntimeActionDefinition = {
  kind: SURFACE_RUN,

  onIntent({ action, intent, query }) {
    if (
      intent.type !== "move" ||
      intent.cause.type !== "player-input" ||
      intent.actorId !== action.ownerEntityId
    )
      return;
    const owner = query.entity(intent.actorId);
    if (!owner || !readBobbySpeedBoost(owner.state)) return;
    // 板上的输入不提前计入离板后的续按窗口。
    if (
      intent.direction === action.state.direction &&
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
    const state = action.state as SurfaceRunState;
    if (state.delayMs > 0) {
      state.delayMs -= time.stepMs;
      if (state.delayMs > time.stepMs / 2) return "running";
      state.delayMs = 0;
    }

    const step = nextStep(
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
      ? resolveActionMovementCadenceMs(action, SPEED_MOVEMENT.full, time.stepMs)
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
    if (result.moved) {
      const duration = query.motionForEntity(ownerId)?.durationMs;
      action.state.slideMs = duration || ICE_MOVEMENT.normalCellMs;
      return;
    }
    if (readBobbySpeedBoost(query.entity(ownerId)?.state))
      commands.emit({ type: "speed-impact", entityId: ownerId });
    commands.cancelAction(action.id);
  },

  onCancel({ action, reason, query, commands }) {
    if (reason === "owner-destroyed" || action.ownerEntityId === undefined) return;
    const owner = query.entity(action.ownerEntityId);
    if (owner) clearBoost(owner, commands);
  },
};
