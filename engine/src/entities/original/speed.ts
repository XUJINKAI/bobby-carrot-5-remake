import { MapEntityTypeId } from "@bobby/model";
import type { Behavior } from "../../world/behavior/Behavior.js";
import type { EntityModule, EntityModuleDefinition } from "../EntityModule.js";
import { createGroundMovement, enterGroundSurface } from "../player/BobbyMovement.js";
import { surfaceAt } from "../player/GroundMovement.js";
import {
  atlasVisual,
  directionCell,
  tileCell,
  originalModule,
} from "./module.js";

const speedBoost: Behavior = {
  id: "speed-boost",
  onInitialize({ self, query, commands }) {
    const surface = surfaceAt(query, self.presence.cell);
    if (surface?.kind !== "speed" || surface.id !== self.entity.id) return;
    const actors = query.presencesAt(self.presence.cell)
      .filter((presence) => presence.facts.includes("player"))
      .map((presence) => presence.entityId)
      .sort((left, right) => left - right);
    for (const actorId of actors)
      commands.startAction(createGroundMovement(actorId, surface.direction));
  },
  onEnter: enterGroundSurface,
};

const definition: EntityModuleDefinition = {
  type: MapEntityTypeId.SPEED,
  presenceFacts: ["walkable"],
  presentation: { name: "Speed" },
};

export const speed: EntityModule = originalModule(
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
