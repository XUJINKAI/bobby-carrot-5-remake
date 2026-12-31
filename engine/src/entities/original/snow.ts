import { MapEntityTypeId, type Direction } from "@bobby/model";
import { accrueActionDeadline } from "../../world/action/ActionDeadline.js";
import type { RuntimeActionDefinition } from "../../world/action/RuntimeAction.js";
import type { Behavior } from "../../world/behavior/Behavior.js";
import type { EntityId } from "../../world/entity/EntityInstance.js";
import type { EntityModule, EntityModuleDefinition } from "../EntityModule.js";
import { MOVEMENT } from "../movement/MovementTuning.js";
import {
  canContinueShoveling,
  createBobbyMovement,
  type ShovelRetry,
} from "../player/BobbyMovement.js";
import { bobbyMountId, readBobbyInventory } from "../player/BobbyState.js";
import { RuntimeEntityTypeId } from "../runtime-types.js";
import { staticEntity, tileCell } from "./module.js";

const SHOVEL_ACTION = "shovel-snow";

type ShovelState = {
  snowId: EntityId;
  retry: ShovelRetry;
  durationMs: number;
  elapsedMs: number;
};

const shovelSnow: Behavior = {
  id: SHOVEL_ACTION,
  onTouch({ actor, self, direction, query, commands }) {
    if (!query.entityHasFact(actor.id, "player") ||
      bobbyMountId(actor.state) !== null)
      return;
    if (!readBobbyInventory(actor.state).shovel) {
      commands.emit({
        type: "missing-item",
        actorId: actor.id,
        entityId: self.entity.id,
        x: self.presence.cell.x,
        y: self.presence.cell.y,
        data: { item: "shovel" },
      });
      return;
    }
    if (!direction) return;
    const { durationMs } = MOVEMENT.shovel;
    commands.startAction({
      kind: SHOVEL_ACTION,
      ownerEntityId: actor.id,
      blocksInput: true,
      state: {
        snowId: self.entity.id,
        retry: { kind: "shovel-retry", direction, origin: { ...actor.anchor } },
        durationMs,
        elapsedMs: 0,
      } satisfies ShovelState,
    });
    commands.setDirection(actor.id, direction);
    commands.emit({
      type: "shovel-started",
      actorId: actor.id,
      entityId: self.entity.id,
      x: self.presence.cell.x,
      y: self.presence.cell.y,
      direction,
      data: { durationMs },
    });
  },
};

const shovelAction: RuntimeActionDefinition = {
  kind: SHOVEL_ACTION,
  onIntent({ action, intent }) {
    if (intent.type === "move" &&
      intent.cause.type === "player-input" &&
      intent.actorId === action.ownerEntityId)
      return "consumed";
  },
  update({ action, time, query, commands }) {
    const actorId = action.ownerEntityId;
    const actor = actorId === undefined ? undefined : query.entity(actorId);
    const { snowId, retry, durationMs } = action.state as ShovelState;
    if (!actor || !canContinueShoveling(actor, retry)) return "complete";
    const snow = query.entity(snowId);
    if (!snow || snow.type !== MapEntityTypeId.SNOW) return "complete";
    const { origin, direction } = retry;
    const target = adjacentCell(origin.x, origin.y, direction);
    if (snow.anchor.x !== target.x || snow.anchor.y !== target.y)
      return "complete";
    if (accrueActionDeadline(action, time) + time.stepMs / 2 < durationMs)
      return "running";

    commands.destroy(snow.id);
    if (!query.allPresencesAt(target).some((presence) => presence.facts.includes("walkable")))
      commands.spawn({
        type: RuntimeEntityTypeId.SHOVEL_CLEARED_GROUND,
        x: target.x,
        y: target.y,
      });
    commands.emit({
      type: "shovel",
      actorId: actor.id,
      entityId: snow.id,
      x: target.x,
      y: target.y,
      direction,
    });
    // 清雪提交后，Bobby 的单步请求从下一拍开始，按届时的格子状态重新判定通行。
    commands.startAction(createBobbyMovement(actor.id, retry));
    return "complete";
  },
};

const definition: EntityModuleDefinition = {
  type: MapEntityTypeId.SNOW,
  presenceFacts: ["blocking", "contact-cover", "growth-substrate"],
  presentation: { name: "Snow" },
};

const base = staticEntity(
  definition,
  tileCell(MapEntityTypeId.SNOW),
  [{ behavior: shovelSnow }],
);

export const snow: EntityModule = {
  ...base,
  runtimeActions: [shovelAction],
};

function adjacentCell(x: number, y: number, direction: Direction) {
  switch (direction) {
    case "up":
      return { x, y: y - 1 };
    case "down":
      return { x, y: y + 1 };
    case "left":
      return { x: x - 1, y };
    case "right":
      return { x: x + 1, y };
  }
}
