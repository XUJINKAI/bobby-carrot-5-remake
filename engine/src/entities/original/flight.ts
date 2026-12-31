import { MapEntityTypeId } from "@bobby/model";
import type { Behavior, BehaviorContext } from "../../world/behavior/Behavior.js";
import type { EntityModule, EntityModuleDefinition } from "../EntityModule.js";
import { createBobbyMovement } from "../player/BobbyMovement.js";
import {
  bobbyMountId,
  isBobbyFlying,
  patchBobbyFlight,
  readBobbyInventory,
} from "../player/BobbyState.js";
import {
  atlasVisual,
  tileCell,
  originalModule,
} from "./module.js";

function takeoffPassage({ actor, query }: BehaviorContext) {
  if (
    !query.entityHasFact(actor.id, "player") ||
    bobbyMountId(actor.state) !== null ||
    isBobbyFlying(actor.state)
  )
    return { passable: false, reason: "whirlwind-collision" };
  return readBobbyInventory(actor.state).kite
    ? { passable: true, reason: "kite-takeoff" }
    : { passable: false, reason: "whirlwind-needs-kite" };
}

const whirlwindBehavior: Behavior = {
  id: "kite-takeoff",
  canEnter: takeoffPassage,
  onTouch(context) {
    if (takeoffPassage(context).reason !== "whirlwind-needs-kite") return;
    const { actor, self, commands } = context;
    commands.emit({
      type: "missing-item",
      actorId: actor.id,
      entityId: self.entity.id,
      x: self.presence.cell.x,
      y: self.presence.cell.y,
      data: { item: "kite" },
    });
  },
  onEnter(context) {
    if (!takeoffPassage(context).passable) return;
    const { actor, self, commands } = context;
    commands.setState(actor.id, patchBobbyFlight(actor.state, false, "takeoff"));
    commands.startAction(createBobbyMovement(actor.id));
    commands.emit({
      type: "kite-takeoff-started",
      entityId: actor.id,
      x: self.presence.cell.x,
      y: self.presence.cell.y,
    });
  },
  onArrive({ actor, query, commands }) {
    if (
      !query.entityHasFact(actor.id, "player") ||
      actor.state?.flightTransition !== "takeoff"
    )
      return;
    commands.setState(actor.id, patchBobbyFlight(actor.state, true));
    commands.emit({ type: "kite-airborne", entityId: actor.id });
  },
};

const landingBehavior: Behavior = {
  id: "kite-landing",
  onEnter({ actor, self, commands }) {
    if (!isBobbyFlying(actor.state)) return;
    commands.setState(actor.id, patchBobbyFlight(actor.state, true, "landing"));
    commands.emit({
      type: "kite-landing-started",
      entityId: actor.id,
      x: self.presence.cell.x,
      y: self.presence.cell.y,
    });
  },
  onArrive({ actor, self, direction, commands }) {
    if (
      !isBobbyFlying(actor.state) ||
      actor.state?.flightTransition !== "landing"
    )
      return;
    commands.setState(actor.id, patchBobbyFlight(actor.state, false));
    commands.emit({ type: "kite-landed", entityId: actor.id });
    const runoutDirection = direction ?? actor.direction;
    if (!runoutDirection) return;
    commands.startAction(createBobbyMovement(actor.id, {
      kind: "flight-landing",
      direction: runoutDirection,
      sourceEntityId: self.entity.id,
    }));
  },
};

const whirlwindDefinition: EntityModuleDefinition = {
  type: MapEntityTypeId.WHIRLWIND,
  presenceFacts: ["blocking", "vertical-occupant"],
  presentation: { name: "Whirlwind" },
};

export const whirlwind: EntityModule = originalModule(
  whirlwindDefinition,
  atlasVisual(whirlwindDefinition, tileCell(MapEntityTypeId.WHIRLWIND)),
  [{ behavior: whirlwindBehavior }],
);

const landingDefinition: EntityModuleDefinition = {
  type: MapEntityTypeId.LANDING,
  presenceFacts: ["vertical-occupant"],
  presentation: { name: "Landing" },
};

export const landing: EntityModule = originalModule(
  landingDefinition,
  atlasVisual(landingDefinition, tileCell(MapEntityTypeId.LANDING)),
  [{ behavior: landingBehavior }],
);
