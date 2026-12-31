import {
  MapEntityTypeId,
  type Direction,
  type JsonValue,
} from "@bobby/model";
import type { WorldCommandApi } from "../../world/behavior/CommandQueue.js";
import type { WorldQueryApi } from "../../world/behavior/WorldQueryApi.js";
import type { CellPosition, EntityInstance } from "../../world/entity/EntityInstance.js";
import {
  MOVEMENT,
  type ActionMovementCadence,
} from "../movement/MovementTuning.js";
import {
  oppositeDirection,
  selectPlatformRoute,
  type PlatformRouteResult,
} from "./moving-platform-collision.js";

const WIND_PRIORITY: readonly Direction[] = ["up", "down", "left", "right"];

export interface CloudRoute {
  direction: Direction;
  movement: ActionMovementCadence;
  windFocusHandoff: boolean;
}

export function nextCloudRoute(
  query: WorldQueryApi,
  entity: Readonly<EntityInstance>,
): PlatformRouteResult<CloudRoute> {
  const currentDirection = entity.state?.moving === true ? entity.direction : undefined;
  const switches = query.entitiesMatching({
    kind: "type",
    value: MapEntityTypeId.WIND_SWITCH,
  }).filter((item) => item.state?.active === true);
  const windmills = switches.length ? query.entitiesMatching({
    kind: "type",
    value: MapEntityTypeId.WINDMILL,
  }) : [];

  // 镜头抵达前风向已经阻挡逆行，抵达后才能推动云朵。见 original-passage.md 第 6 节。
  function windAt(cell: CellPosition, direction: Direction, requireReady = false) {
    return switches.some((item) =>
      item.direction === direction && (!requireReady || item.state?.windPending !== true)
    ) && windmills.some((mill) =>
      mill.direction === direction && insideWindRange(cell, mill.anchor, direction)
    );
  }

  const candidates = WIND_PRIORITY.filter((direction) =>
    direction !== currentDirection && windAt(entity.anchor, direction, true)
  ).map((direction) => ({ direction }));
  if (currentDirection) candidates.push({ direction: currentDirection });
  const route = selectPlatformRoute(
    query,
    entity,
    candidates,
    "sky",
    (target, direction) => !windAt(target, oppositeDirection(direction)),
  );
  if (!route || route === "waiting") return route;
  const { direction } = route;
  return {
    direction,
    movement: MOVEMENT.cloud,
    windFocusHandoff: direction !== currentDirection && switches.some(
      (item) => item.direction === direction && item.state?.windFocusPending === true,
    ),
  };
}

export function consumeWindFocusPending(
  query: WorldQueryApi,
  commands: WorldCommandApi,
  direction: Direction,
): void {
  for (const entity of query.entitiesMatching({
    kind: "type",
    value: MapEntityTypeId.WIND_SWITCH,
  })) {
    if (
      entity.direction !== direction ||
      entity.state?.windFocusPending !== true
    )
      continue;
    commands.setState(entity.id, {
      ...entity.state,
      windFocusPending: false,
    });
  }
}

export function isMatchingCloudParking(
  query: WorldQueryApi,
  cloud: Readonly<EntityInstance>,
): boolean {
  const color = cloudColor(cloud.state?.color);
  return query.presencesAt(cloud.anchor).some((presence) => {
    const parking = query.entity(presence.entityId);
    return parking?.type === MapEntityTypeId.CLOUD_PARKING &&
      cloudColor(parking.state?.color) === color;
  });
}

export function cloudColor(
  value: JsonValue | undefined,
): "red" | "purple" | "green" {
  return value === "purple" || value === "green" ? value : "red";
}

function insideWindRange(
  cell: CellPosition,
  windmill: CellPosition,
  direction: Direction,
): boolean {
  const dx = cell.x - windmill.x;
  const dy = cell.y - windmill.y;
  const { rangeCells } = MOVEMENT.windmill;
  if (direction === "up") return dx === 0 && dy < 0 && -dy <= rangeCells;
  if (direction === "down") return dx === 0 && dy > 0 && dy <= rangeCells;
  if (direction === "left") return dy === 0 && dx < 0 && -dx <= rangeCells;
  return dy === 0 && dx > 0 && dx <= rangeCells;
}
