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
import type { Behavior, BehaviorContext, PassageResult } from "../../world/behavior/Behavior.js";
import type { WorldCommandApi } from "../../world/behavior/CommandQueue.js";
import type { WorldQueryApi } from "../../world/behavior/WorldQueryApi.js";
import type {
  EntityId,
  EntityInstance,
} from "../../world/entity/EntityInstance.js";
import {
  MOVEMENT,
  resolveActionMovementCadenceMs,
} from "../movement/MovementTuning.js";
import { isBobbyFlying } from "../player/BobbyState.js";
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
import { movingPlatformTimingSource } from "./moving-platform-collision.js";

const MOVING_ENTITY_ACTION = "moving-entity";
export const MOVING_PLATFORM_SUPPORT_HEIGHT_PX = 12;

type MovingEntityState = {
  elapsedMs: number;
  cadenceCarryMs: number;
  launchDirection: Direction | null;
};

/** 进格时平台等待乘客，抵达后携带同一组人。飞过平台的角色仍由飞行过程驱动。 */
function platformPassengers(query: WorldQueryApi, platform: Readonly<EntityInstance>) {
  return query.entitiesWithFact("player").filter(
    (actor) =>
      actor.anchor.x === platform.anchor.x &&
      actor.anchor.y === platform.anchor.y &&
      !isBobbyFlying(actor.state),
  );
}

function boardingPassage({ actor, self, query }: BehaviorContext): PassageResult {
  if (!query.entityHasFact(actor.id, "player"))
    return { passable: false, reason: "moving-entity-collision" };
  const moving = self.entity.state?.moving === true ||
    query.motionForEntity(self.entity.id)?.status === "running";
  return moving
    ? { passable: false, reason: "moving-entity-in-motion" }
    : { passable: true, reason: "moving-platform-support" };
}

export const movingPlatformBehavior: Behavior = {
  id: "moving-platform-support",
  planMovement(context) {
    const { actor, query, to } = context;
    const timingSourceEntityId = movingPlatformTimingSource(context);
    return {
      passage: "unrestricted",
      lifecycle: { source: [], target: [] },
      companions: platformPassengers(query, actor).map((passenger) => ({
        entityId: passenger.id,
        to,
        cause: { type: "carry" as const, carrierId: actor.id },
        updateDirection: false,
      })),
      ...(timingSourceEntityId === null ? {} : { timingSourceEntityId }),
      reason: "moving-platform-passage",
    };
  },
  canEnter: boardingPassage,
  canLeave({ actor, query }) {
    return query.entityHasFact(actor.id, "player")
      ? { passable: true, reason: "leave-moving-platform-support" }
      : undefined;
  },
  onArrive(context) {
    if (!boardingPassage(context).passable) return;
    const { actor, self, direction, query, commands } = context;
    // 搭乘先结束角色续行，荷叶再尝试启动。见 docs/reference/original-passage.md 第 9 节。
    stopBobbyMovement(commands, actor.id);
    if (self.entity.type !== MapEntityTypeId.LEAF || !direction) return;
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
};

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
      platformPassengers(query, entity).some(
        (actor) => query.motionForEntity(actor.id)?.status === "running",
      )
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
