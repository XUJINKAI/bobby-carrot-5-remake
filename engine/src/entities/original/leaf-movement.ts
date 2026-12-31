import { MapEntityTypeId, type Direction } from "@bobby/model";
import type { WorldQueryApi } from "../../world/behavior/WorldQueryApi.js";
import type { CellPosition, EntityInstance } from "../../world/entity/EntityInstance.js";
import {
  LEAF_MOVEMENT,
  type ActionMovementCadence,
} from "../movement/MovementCadence.js";
import {
  oppositeDirection,
  selectPlatformRoute,
  type PlatformRouteResult,
} from "./moving-platform-collision.js";

export interface LeafRoute {
  direction: Direction;
  movement: ActionMovementCadence;
}

export function nextLeafRoute(
  query: WorldQueryApi,
  entity: Readonly<EntityInstance>,
  launchDirection: Direction | null,
): PlatformRouteResult<LeafRoute> {
  return selectPlatformRoute(
    query,
    entity,
    leafRouteCandidates(query, entity, launchDirection),
    "water",
    (target, direction) =>
      leafCurrentAt(query, target)?.direction !== oppositeDirection(direction),
  );
}

/** 登叶、漂流和目标格通行共用同一水流定义。见 docs/reference/original-passage.md 第 8 节。 */
export function leafCurrentAt(
  query: WorldQueryApi,
  cell: CellPosition,
): LeafRoute | null {
  for (const presence of query.presencesAt(cell)) {
    const entity = query.entity(presence.entityId);
    if (entity?.type === MapEntityTypeId.WATERFALL)
      return { direction: "down", movement: LEAF_MOVEMENT.waterfall };
    if (entity?.type === MapEntityTypeId.TIDE && entity.direction)
      return { direction: entity.direction, movement: LEAF_MOVEMENT.normal };
  }
  return null;
}

export function leafLaunchRoute(
  current: LeafRoute | null,
  direction: Direction,
): LeafRoute | null {
  if (current?.direction === oppositeDirection(direction)) return null;
  return current?.direction === direction
    ? current
    : { direction, movement: LEAF_MOVEMENT.normal };
}

function leafRouteCandidates(
  query: WorldQueryApi,
  entity: Readonly<EntityInstance>,
  launchDirection: Direction | null,
): readonly LeafRoute[] {
  const current = leafCurrentAt(query, entity.anchor);
  if (launchDirection) {
    const launch = leafLaunchRoute(current, launchDirection);
    return launch ? [launch] : [];
  }

  const routes = current ? [current] : [];
  // 只有正在漂流的荷叶才有原方向可供回退，静止时只等待水流前方清空。
  if (
    entity.state?.moving === true &&
    entity.direction &&
    entity.direction !== current?.direction
  )
    routes.push({ direction: entity.direction, movement: LEAF_MOVEMENT.normal });
  return routes;
}
