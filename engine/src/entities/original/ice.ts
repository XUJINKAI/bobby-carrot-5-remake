import { MapEntityTypeId } from "@bobby/model";
import type { Behavior } from "../../world/behavior/Behavior.js";
import type { EntityModule, EntityModuleDefinition } from "../EntityModule.js";
import { staticEntity, tileCell } from "./module.js";
import { enterRunSurface, surfaceRunAction } from "./surface-run.js";

const slide: Behavior = {
  id: "ice-slide",
  onEnter: enterRunSurface,
};

const definition: EntityModuleDefinition = {
  type: MapEntityTypeId.ICE,
  presenceFacts: ["walkable"],
  presentation: { name: "Ice" },
};

const base = staticEntity(
  definition,
  tileCell(MapEntityTypeId.ICE),
  [{ behavior: slide }],
);

export const ice: EntityModule = {
  ...base,
  runtimeActions: [surfaceRunAction],
};
