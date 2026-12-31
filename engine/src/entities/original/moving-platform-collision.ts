import { MapEntityTypeId, type Direction } from "@bobby/model";
import type { WorldQueryApi } from "../../world/behavior/WorldQueryApi.js";
import type { MovementPlanningContext } from "../../world/movement/MovementPlan.js";
import type { CellPosition, EntityId, EntityInstance } from "../../world/entity/EntityInstance.js";

export type PlatformRouteResult<Route> = Route | "waiting" | null;

/** 依次尝试各载体提供的路线。可通行的备选方向优先于等待。 */
export function selectPlatformRoute<Route extends { direction: Direction }>(
  query: WorldQueryApi,
  mover: Readonly<EntityInstance>,
  candidates: readonly Route[],
  domain: "sky" | "water",
  allowsDirection: (target: CellPosition, direction: Direction) => boolean,
): PlatformRouteResult<Route> {
  let waiting = false;
  for (const candidate of candidates) {
    const { direction } = candidate;
    const target = addDirection(mover.anchor, direction);
    if (!query.inBounds(target)) continue;
    // 原版分别读取 terrain 与 object，接触层覆盖物下的天空或水域仍参与判定。
    if (
      !query.allPresencesAt(target).some((presence) => presence.facts.includes(domain))
    )
      continue;
    if (!allowsDirection(target, direction)) continue;
    const occupancy = platformOccupancy(query, mover, target, direction);
    if (occupancy === "clear") return candidate;
    if (occupancy === "waiting") waiting = true;
  }
  return waiting ? "waiting" : null;
}

function platformOccupancy(
  query: WorldQueryApi,
  mover: Readonly<EntityInstance>,
  target: CellPosition,
  direction: Direction,
): "clear" | "waiting" | "blocked" {
  let waiting = false;
  for (const presence of query.presencesAt(target)) {
    if (presence.entityId === mover.id) continue;
    const occupant = query.entity(presence.entityId);
    if (!occupant) continue;
    if (
      occupant.type === MapEntityTypeId.PLANK ||
      occupant.type === MapEntityTypeId.ICE_BLOCK ||
      occupant.type === MapEntityTypeId.CRUMBLY_ROCK ||
      occupant.type === MapEntityTypeId.FENCE
    )
      return "blocked";
    if (!presence.facts.includes("moving-platform")) continue;
    if (occupant.direction !== direction || occupant.state?.moving !== true)
      return "blocked";

    // motion 到达后会先被移除，前车的续行或停止要到 Action 提交后才可见。
    // 这段时间仍由前车占格，后车保留方向，在下一拍读取已提交的位置。
    waiting = true;
  }
  return waiting ? "waiting" : "clear";
}

/** 后车不慢于前车且即将追上时，直接接入前车的连续移动时间线。 */
export function movingPlatformTimingSource({
  actor, cause, direction, to, query,
}: MovementPlanningContext): EntityId | null {
  const cadenceMs = cause.type === "forced" ? cause.cadenceMs : undefined;
  for (const candidate of query.entitiesWithFact("moving-platform")) {
    if (candidate.id === actor.id) continue;
    const motion = query.motionForEntity(candidate.id);
    if (
      motion?.status === "running" &&
      motion.direction === direction &&
      motion.from.x === to.x &&
      motion.from.y === to.y &&
      (cadenceMs === undefined || cadenceMs <= motion.durationMs)
    )
      return candidate.id;
  }
  return null;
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

export function oppositeDirection(direction: Direction): Direction {
  return { up: "down", down: "up", left: "right", right: "left" }[
    direction
  ] as Direction;
}
