import { MapEntityTypeId } from "@bobby/model";
import type { Behavior } from "../../world/behavior/Behavior.js";
import type { EntityModule, EntityModuleDefinition } from "../EntityModule.js";
import { enterRunSurface, startOnSpeed, surfaceRunAction } from "./surface-run.js";
import {
  atlasVisual,
  directionCell,
  tileCell,
  originalModule,
} from "./module.js";

const speedBoost: Behavior = {
  id: "speed-boost",
  onInitialize: startOnSpeed,
  onEnter: enterRunSurface,
};

const definition: EntityModuleDefinition = {
  type: MapEntityTypeId.SPEED,
  presenceFacts: ["walkable"],
  presentation: { name: "Speed" },
};

const base = originalModule(
  definition,
  atlasVisual(definition, (context) =>
    directionCell(
      context.entity.direction,
      tileCell(MapEntityTypeId.SPEED, { fields: { direction: "up" } }),
      tileCell(MapEntityTypeId.SPEED, { fields: { direction: "down" } }),
      tileCell(MapEntityTypeId.SPEED, { fields: { direction: "left" } }),
      tileCell(MapEntityTypeId.SPEED, { fields: { direction: "right" } }),
    ),
  ),
  [{ behavior: speedBoost }],
);

export const speed: EntityModule = {
  ...base,
  runtimeActions: [surfaceRunAction],
};
