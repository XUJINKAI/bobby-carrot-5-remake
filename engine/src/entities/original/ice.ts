import { MapEntityTypeId } from "@bobby/model";
import type { Behavior } from "../../world/behavior/Behavior.js";
import type { EntityModule, EntityModuleDefinition } from "../EntityModule.js";
import { staticEntity, tileCell } from "./module.js";
import { enterGroundSurface } from "../player/BobbyMovement.js";

const slide: Behavior = {
  id: "ice-slide",
  onEnter: enterGroundSurface,
};

const definition: EntityModuleDefinition = {
  type: MapEntityTypeId.ICE,
  presenceFacts: ["walkable"],
  presentation: { name: "Ice" },
};

export const ice: EntityModule = staticEntity(
  definition,
  tileCell(MapEntityTypeId.ICE),
  [{ behavior: slide }],
);
