import { MapEntityTypeId, type Direction } from "@bobby/model";
import type { WorldQueryApi } from "../../world/behavior/WorldQueryApi.js";
import type { CellPosition, EntityInstance } from "../../world/entity/EntityInstance.js";
import {
  LEAF_MOVEMENT,
  type ActionMovementCadence,
} from "../movement/MovementCadence.js";
import {
  addDirection,
  movingSupportOccupiedAt,
  oppositeDirection,
} from "./moving-platform-collision.js";

export interface LeafRoute {
  direction: Direction;
  movement: ActionMovementCadence;
}

export function nextLeafRoute(
  query: WorldQueryApi,
  entity: Readonly<EntityInstance>,
  launchDirection: Direction | null,
): LeafRoute | null {
  const candidates = leafRouteCandidates(query, entity, launchDirection);
  return candidates.find(({ direction }) =>
    canEnterLeafDomain(query, entity, direction)
  ) ?? null;
}

/**
 * motion 到达与 Action 结算位于同一 tick 的不同阶段。前方载体正在
 * 决定续行或停止时，Leaf 需要保留 Action 到下一 tick 再重试。
 */
export function leafRouteAwaitsMovingSupportSettlement(
  query: WorldQueryApi,
  entity: Readonly<EntityInstance>,
  launchDirection: Direction | null,
): boolean {
  return leafRouteCandidates(query, entity, launchDirection).some(
    ({ direction }) =>
      query.presencesAt(addDirection(entity.anchor, direction)).some(
        (presence) => {
          if (presence.entityId === entity.id) return false;
          const occupant = query.entity(presence.entityId);
          if (
            occupant?.type !== MapEntityTypeId.CLOUD &&
            occupant?.type !== MapEntityTypeId.LEAF
          )
            return false;
          return occupant.direction === direction &&
            occupant.state?.moving === true &&
            query.motionForEntity(occupant.id)?.status !== "running";
        },
      ),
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

function canEnterLeafDomain(
  query: WorldQueryApi,
  entity: Readonly<EntityInstance>,
  direction: Direction,
): boolean {
  const target = addDirection(entity.anchor, direction);
  if (!query.inBounds(target)) return false;
  // 原版分别读取 terrain 与 object；Beanstalk 等 contact-cover 不应隐藏底层水域。
  if (
    !query.allPresencesAt(target).some((presence) =>
      presence.facts.includes("water")
    )
  )
    return false;
  if (movingSupportOccupiedAt(query, entity, target, direction)) return false;

  return leafCurrentAt(query, target)?.direction !== oppositeDirection(direction);
}
