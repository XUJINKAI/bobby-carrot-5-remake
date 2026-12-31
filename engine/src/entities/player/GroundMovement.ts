import { MapEntityTypeId, type Direction } from "@bobby/model";
import type { WorldQueryApi } from "../../world/behavior/WorldQueryApi.js";
import type { CellPosition, EntityId } from "../../world/entity/EntityInstance.js";
import { MOVEMENT } from "../movement/MovementTuning.js";
import type { BobbySpeedBoostState } from "./BobbyState.js";

type Surface =
  | { kind: "speed"; id: EntityId; direction: Direction }
  | { kind: "ice"; id: EntityId };

export function surfaceAt(query: WorldQueryApi, cell: CellPosition): Surface | null {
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

interface SurfaceStep {
  direction: Direction;
  remaining: number;
  boost: BobbySpeedBoostState | null;
  iceId?: EntityId;
}

/** 速度余量决定步速，出发格决定滑行姿势。原版依据见 docs/reference/runtime-animation.md。 */
export function resolveGroundStep(
  surface: Surface | null,
  direction: Direction,
  remaining: number,
  sameDirectionRequested: boolean,
): SurfaceStep | null {
  const belt = surface?.kind === "speed";
  const ice = surface?.kind === "ice";
  const available = belt || sameDirectionRequested
    ? MOVEMENT.speed.continuationCells
    : remaining;
  if (!available && !ice) return null;
  const heading = belt ? surface.direction : direction;
  const nextRemaining = ice && available > 0
    ? MOVEMENT.speed.continuationCells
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
