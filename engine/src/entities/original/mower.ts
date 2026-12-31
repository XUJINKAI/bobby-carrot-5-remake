import { MapEntityTypeId } from "@bobby/model";
import type { Behavior, BehaviorContext, PassageResult } from "../../world/behavior/Behavior.js";
import type { EntityId } from "../../world/entity/EntityInstance.js";
import type {
  EntityModule,
  EntityModuleDefinition,
} from "../EntityModule.js";
import { stopBobbyMovement } from "../player/BobbyMovement.js";
import {
  bobbyMountId,
  drivenMower,
  patchBobbyMount,
  readBobbyInventory,
  readBobbySpeedBoost,
} from "../player/BobbyState.js";
import {
  atlasVisual,
  tileCell,
  originalModule,
} from "./module.js";

function mowerPassage({ actor, query }: BehaviorContext): PassageResult {
  if (!query.entityHasFact(actor.id, "player") || bobbyMountId(actor.state) !== null)
    return { passable: false, reason: "mower-collision" };
  return readBobbyInventory(actor.state).gas
    ? { passable: true, reason: "mount-mower" }
    : { passable: false, reason: "mower-needs-gas" };
}

function changeDrivenMower({ actor, commands }: BehaviorContext, mowerId: EntityId | null): void {
  // 先提交驾驶关系，续行的 onCancel 才能基于最新角色状态清除加速。
  commands.setState(actor.id, patchBobbyMount(actor.state, mowerId));
  stopBobbyMovement(commands, actor.id);
}

function updateDrivingMusic({ actor, query, commands }: BehaviorContext, track: "mow" | null): void {
  // 驾驶关系按角色保存，地图音乐由所有驾驶者共享。
  if (query.entitiesWithFact("player").some(
    (other) => other.id !== actor.id && drivenMower(other.state, query),
  )) return;
  commands.emit({ type: "music-state", data: { source: "mower", track } });
}

const mowerVehicle: Behavior = {
  id: "mower-vehicle",
  canEnter: mowerPassage,
  canLeave({ actor, self, query, movement }) {
    if (bobbyMountId(actor.state) !== self.entity.id) return;
    if (movement && query.hasFactAt(movement.to, "moving-platform"))
      return { passable: false, reason: "mower-cannot-enter-moving-platform" };
    if (movement && query.hasFactAt(movement.to, "elevated-obstacle"))
      return { passable: false, reason: "mower-cannot-enter-elevated-obstacle" };
    return { passable: true, reason: "drive-mower" };
  },
  onTouch(context) {
    if (mowerPassage(context).reason !== "mower-needs-gas") return;
    const { actor, self, commands } = context;
    commands.emit({
      type: "missing-item",
      actorId: actor.id,
      entityId: self.entity.id,
      x: self.presence.cell.x,
      y: self.presence.cell.y,
      data: { item: "gas" },
    });
  },
  onArrive(context) {
    if (!mowerPassage(context).passable) return;
    const { actor, self, commands } = context;
    changeDrivenMower(context, self.entity.id);
    commands.emit({
      type: "mower-mounted",
      entityId: actor.id,
      x: self.presence.cell.x,
      y: self.presence.cell.y,
      data: { mowerId: self.entity.id },
    });
    updateDrivingMusic(context, "mow");
  },
};

const mowerParking: Behavior = {
  id: "mower-parking",
  onArrive(context) {
    const { actor, self, query, commands } = context;
    const mower = drivenMower(actor.state, query);
    if (!mower) return;
    changeDrivenMower(context, null);
    // 原版停车直接落在右侧一格，见 docs/reference/original-passage.md 第 3 节。
    const { x, y } = self.presence.cell;
    const exitX = x + 1;
    commands.relocate(actor.id, exitX, y);
    commands.emit({
      type: "mower-dismounted",
      entityId: actor.id,
      x,
      y,
      data: { mowerId: mower.id, exitX },
    });
    updateDrivingMusic(context, null);
  },
};

const smashCrumblyRock: Behavior = {
  id: "smash-crumbly-rock",
  resolveEntry({ actor, self, query, commands }) {
    if (!drivenMower(actor.state, query) || !readBobbySpeedBoost(actor.state))
      return { result: "blocked", reason: "crumbly-rock" };
    commands.destroy(self.entity.id);
    commands.emit({
      type: "crumbly-rock-smashed",
      entityId: self.entity.id,
      x: self.presence.cell.x,
      y: self.presence.cell.y,
      data: { shakeSteps: 8 },
    });
    return { result: "clear-and-pass", reason: "speed-mower-smash" };
  },
};

const mowerDefinition: EntityModuleDefinition = {
  type: MapEntityTypeId.MOWER,
  presenceFacts: ["blocking", "vertical-occupant"],
  presentation: { name: "Mower" },
};

export const mower: EntityModule = originalModule(
  mowerDefinition,
  atlasVisual(mowerDefinition, ({ query, entity }) => {
    const driven = query.entitiesWithFact("player").some(
      (actor) => bobbyMountId(actor.state) === entity.id,
    );
    return driven ? null : tileCell(MapEntityTypeId.MOWER);
  }),
  [{ behavior: mowerVehicle }],
);

const parkingDefinition: EntityModuleDefinition = {
  type: MapEntityTypeId.MOWER_PARKING,
  presenceFacts: ["walkable"],
  presentation: { name: "Mower Parking" },
};

export const mowerParkingTile: EntityModule = originalModule(
  parkingDefinition,
  atlasVisual(parkingDefinition, tileCell(MapEntityTypeId.MOWER_PARKING)),
  [{ behavior: mowerParking }],
);

const crumblyRockDefinition: EntityModuleDefinition = {
  type: MapEntityTypeId.CRUMBLY_ROCK,
  presenceFacts: ["blocking", "vertical-occupant"],
  presentation: { name: "Crumbly Rock" },
};

export const crumblyRockVisual = atlasVisual(
  crumblyRockDefinition,
  tileCell(MapEntityTypeId.CRUMBLY_ROCK),
);

export const crumblyRock: EntityModule = originalModule(
  crumblyRockDefinition,
  crumblyRockVisual,
  [{ behavior: smashCrumblyRock }],
);
