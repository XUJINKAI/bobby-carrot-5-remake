import {
  MapEntityTypeId,
  type Direction,
  type EntityType,
} from "@bobby/model";
import type {
  RuntimeActionDefinition,
  RuntimeActionSpec,
} from "../../world/action/RuntimeAction.js";
import {
  accrueActionDeadline,
  consumeActionDeadline,
} from "../../world/action/ActionDeadline.js";
import type { Behavior } from "../../world/behavior/Behavior.js";
import type { WorldCommandApi } from "../../world/behavior/CommandQueue.js";
import type { WorldQueryApi } from "../../world/behavior/WorldQueryApi.js";
import type {
  EntityId,
  EntityInstance,
} from "../../world/entity/EntityInstance.js";
import { createMovingPlatformSupportBehavior } from "../behaviors/moving-platform-support.js";
import {
  MOVEMENT,
  resolveActionMovementCadenceMs,
} from "../movement/MovementTuning.js";
import { stopBobbyMovement } from "../player/BobbyMovement.js";
import {
  consumeWindFocusPending,
  isMatchingCloudParking,
  nextCloudRoute,
} from "./cloud-movement.js";
import {
  leafCurrentAt,
  leafLaunchRoute,
  nextLeafRoute,
} from "./leaf-movement.js";

const MOVING_ENTITY_ACTION = "moving-entity";
export const MOVING_PLATFORM_SUPPORT_HEIGHT_PX = 12;

type MovingEntityState = {
  elapsedMs: number;
  cadenceCarryMs: number;
  launchDirection: Direction | null;
};

/** 原版 Leaf / Cloud 在通用承载规则之上共用同一移动 Action 生命周期。 */
export const movingPlatformBehavior: Behavior = createMovingPlatformSupportBehavior({
  onArrive({ actor, self, direction, query, commands }) {
    if (
      !direction ||
      !query.entityHasFact(actor.id, "player") ||
      self.entity.type !== MapEntityTypeId.LEAF ||
      self.entity.state?.moving === true ||
      query.motionForEntity(self.entity.id)?.status === "running"
    )
      return;

    // 登叶即交还地面移动权，能否漂流由荷叶独立判断。见 original-passage.md 第 8 节。
    stopBobbyMovement(commands, actor.id);
    const launch = leafLaunchRoute(leafCurrentAt(query, self.entity.anchor), direction);
    if (!launch) return;

    commands.setState(self.entity.id, {
      ...self.entity.state,
      moving: true,
      runtimeStarted: true,
    });
    commands.setDirection(self.entity.id, direction);
    commands.startAction(
      createMovingEntityAction(self.entity.id, launch.movement.cellMs, direction),
    );
  },
  onTick({ self, query, commands }) {
    if (self.entity.state?.runtimeStarted === true) return;
    const cellMs = automaticMovementMs(query, self.entity);
    if (cellMs === null) return;
    commands.setState(self.entity.id, {
      ...self.entity.state,
      moving: false,
      runtimeStarted: true,
    });
    commands.startAction(createMovingEntityAction(self.entity.id, cellMs));
  },
});

export const movingEntityAction: RuntimeActionDefinition = {
  kind: MOVING_ENTITY_ACTION,
  onRepeat(state, incoming) {
    // 堵塞的水流仍在等待。登叶时从抵达点重新计时，首步只尝试登叶方向。
    Object.assign(state, incoming);
  },
  update({ action, time, query, commands }) {
    const entityId = action.ownerEntityId;
    if (entityId === undefined) return "complete";
    const entity = query.entity(entityId);
    if (!entity) return "complete";
    const state = action.state as MovingEntityState;
    accrueActionDeadline(action, time);
    if (
      query.motionForEntity(entityId)?.status === "running" ||
      coLocatedPlayerIsMoving(query, entity)
    )
      return "running";

    if (isCloud(entity.type) && isMatchingCloudParking(query, entity))
      return stopMovingEntity(entity, commands, false);

    const route = isCloud(entity.type)
      ? nextCloudRoute(query, entity)
      : nextLeafRoute(query, entity, state.launchDirection);
    if (route === "waiting") return "running";
    if (route && !consumeActionDeadline(action, route.movement.cellMs, time.stepMs / 2))
      return "running";

    // 首步即使受阻也已尝试过，下次由所在格水流决定方向。
    state.launchDirection = null;
    if (!route) {
      return stopMovingEntity(
        entity,
        commands,
        automaticMovementMs(query, entity) !== null,
      );
    }

    if (entity.direction !== route.direction)
      commands.setDirection(entityId, route.direction);
    const windFocusHandoff = "windFocusHandoff" in route &&
      route.windFocusHandoff;
    commands.setState(entityId, {
      ...entity.state,
      moving: true,
      ...(windFocusHandoff ? { windFocusHandoff: route.direction } : {}),
    });
    if (windFocusHandoff)
      consumeWindFocusPending(query, commands, route.direction);
    return {
      status: "running",
      intents: [
        {
          type: "move",
          actorId: entityId,
          direction: route.direction,
          cause: {
            type: "forced",
            mechanism: isCloud(entity.type) ? "cloud" : "leaf",
            cadenceMs: resolveActionMovementCadenceMs(
              action,
              route.movement,
              time.stepMs,
            ),
          },
        },
      ],
    };
  },
  onIntentResult({ action, result, query, commands }) {
    if (result.moved) return;
    const entityId = action.ownerEntityId;
    const entity = entityId === undefined ? undefined : query.entity(entityId);
    if (!entity) return;
    const keepAction = automaticMovementMs(query, entity) !== null;
    stopMovingEntity(entity, commands, keepAction);
    if (!keepAction) commands.cancelAction(action.id);
  },
  onCancel({ action, reason, query, commands }) {
    const entityId = action.ownerEntityId;
    const entity = entityId === undefined ? undefined : query.entity(entityId);
    if (entity && reason !== "owner-destroyed")
      stopMovingEntity(entity, commands);
  },
};

function createMovingEntityAction(
  ownerEntityId: EntityId,
  initialElapsedMs: number,
  launchDirection: Direction | null = null,
): RuntimeActionSpec {
  return {
    kind: MOVING_ENTITY_ACTION,
    ownerEntityId,
    state: {
      elapsedMs: initialElapsedMs,
      cadenceCarryMs: 0,
      launchDirection,
    } satisfies MovingEntityState,
  };
}

function automaticMovementMs(
  query: WorldQueryApi,
  entity: Readonly<EntityInstance>,
): number | null {
  return isCloud(entity.type)
    ? MOVEMENT.cloud.cellMs
    : leafCurrentAt(query, entity.anchor)?.movement.cellMs ?? null;
}

function coLocatedPlayerIsMoving(
  query: WorldQueryApi,
  platform: Readonly<EntityInstance>,
): boolean {
  return query.entitiesWithFact("player").some(
    (actor) =>
      actor.anchor.x === platform.anchor.x &&
      actor.anchor.y === platform.anchor.y &&
      query.motionForEntity(actor.id)?.status === "running",
  );
}

function stopMovingEntity(
  entity: Readonly<EntityInstance>,
  commands: WorldCommandApi,
  keepAction = false,
) {
  if (entity.state?.moving === true)
    commands.setState(entity.id, { ...entity.state, moving: false });
  return keepAction ? "running" as const : "complete" as const;
}

function isCloud(type: EntityType): boolean {
  return type === MapEntityTypeId.CLOUD;
}
