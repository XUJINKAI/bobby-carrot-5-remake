import test from "node:test";
import assert from "node:assert/strict";
import { MapEntityTypeId } from "@bobby/model";
import { createBuiltinVisualRegistry } from "../../engine/dist/entities/registry.js";
import { VisualRuntime } from "../../engine/dist/visual/VisualRuntime.js";
import { World } from "../support/engine/World.mjs";

function move(world, actorId, direction) {
  return world.step({
    intents: [
      {
        type: "move",
        actorId,
        direction,
        cause: { type: "player-input" },
      },
    ],
  });
}

test("Mower 缺少 Gas 时报告完整 missing-item 事件", () => {
  const world = new World({
    schemaVersion: 1,
    width: 2,
    height: 1,
    entities: [
      { type: "grass", variant: "ts-10-1", x: 0, y: 0 },
      { type: "grass", variant: "ts-10-1", x: 1, y: 0 },
      { type: MapEntityTypeId.MOWER, x: 1, y: 0 },
      { type: MapEntityTypeId.BOBBY, x: 0, y: 0, direction: "right" },
    ],
  });
  const actor = world.query.entitiesWithFact("player")[0];
  const mower = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.MOWER })[0];

  const result = move(world, actor.id, "right");

  assert.equal(result.moves[0].moved, false);
  assert.deepEqual(
    result.events.find((event) => event.type === "missing-item"),
    {
      type: "missing-item",
      actorId: actor.id,
      entityId: mower.id,
      x: 1,
      y: 0,
      data: { item: "gas" },
    },
  );
});

test("持铲驾驶割草机遇雪和水上浮板时，人车一起停在原格", () => {
  const world = new World({
    schemaVersion: 1,
    width: 5,
    height: 2,
    entities: [
      ...[0, 1, 3, 4].map((x) => ({ type: "grass", variant: "ts-10-1", x, y: 0 })),
      { type: "bobby", x: 0, y: 0 },
      { type: "gas", x: 1, y: 0 },
      { type: "shovel-pickup", x: 2, y: 0 },
      { type: "mower", x: 3, y: 0 },
      { type: "snow", x: 4, y: 0 },
      { type: "water", x: 3, y: 1 },
      { type: "plank", x: 3, y: 1, stackOrder: 1 },
    ],
  }, { motionDurationMs: 100 });
  const actor = world.query.entitiesWithFact("player")[0];
  const mower = world.query.entitiesMatching({ kind: "type", value: "mower" })[0];
  for (let tick = 1; tick <= 3; tick++) {
    assert.equal(move(world, actor.id, "right").moves[0].moved, true);
    world.update({ tick, stepMs: 100 });
  }
  assert.equal(world.entity(actor.id).state.shovel, true);
  for (const direction of ["right", "down"]) {
    const result = move(world, actor.id, direction);
    assert.equal(result.moves[0].moved, false);
    assert.deepEqual(result.events, []);
    assert.equal(world.isInputBlockedFor(actor.id), false);
    assert.equal(world.entity(actor.id).state.mountId, mower.id);
    assert.deepEqual(world.entity(actor.id).anchor, { x: 3, y: 0 });
    assert.deepEqual(world.entity(mower.id).anchor, { x: 3, y: 0 });
  }
});

test("Mower mounts on arrival, cuts on arrival, and parks with Bobby to the right", () => {
  const world = new World(
    {
      schemaVersion: 1,
      width: 6,
      height: 1,
      entities: [
        ...Array.from({ length: 6 }, (_, x) => ({
          type: "grass",
          variant: "ts-10-1",
          x,
          y: 0,
        })),
        { type: MapEntityTypeId.GAS, x: 1, y: 0 },
        { type: MapEntityTypeId.MOWER, x: 2, y: 0 },
        { type: MapEntityTypeId.HIGH_GRASS, x: 3, y: 0 },
        { type: MapEntityTypeId.MOWER_PARKING, x: 4, y: 0 },
        { type: MapEntityTypeId.BOBBY, x: 0, y: 0, direction: "right" },
      ],
    },
    { motionDurationMs: 100 },
  );
  const actor = world.query.entitiesWithFact("player")[0];
  const mower = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.MOWER })[0];

  const visual = new VisualRuntime(createBuiltinVisualRegistry(), 48);
  function mowerVisible() {
    return visual.scene(world).world.some((item) => item.presence.entityId === mower.id);
  }
  move(world, actor.id, "right");
  world.update({ tick: 1, stepMs: 100 });
  assert.equal(world.entity(actor.id).state.gas, true);

  move(world, actor.id, "right");
  world.update({ tick: 2, stepMs: 50 });
  assert.equal(world.entity(actor.id).state.mountId, undefined);
  assert.equal(mowerVisible(), true);
  const mounted = world.update({ tick: 3, stepMs: 50 });
  assert.equal(world.entity(actor.id).state.mountId, mower.id);
  assert.equal(mowerVisible(), false);
  assert.deepEqual(
    mounted.events.find((event) => event.type === "music-state")?.data,
    { source: "mower", track: "mow" },
  );

  move(world, actor.id, "right");
  assert.deepEqual(world.entity(mower.id).anchor, { x: 3, y: 0 });
  assert.equal(world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.HIGH_GRASS }).length, 1);
  world.update({ tick: 4, stepMs: 100 });
  assert.equal(world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.HIGH_GRASS }).length, 0);

  move(world, actor.id, "right");
  const parked = world.update({ tick: 5, stepMs: 100 });
  assert.deepEqual(world.entity(mower.id).anchor, { x: 4, y: 0 });
  assert.deepEqual(world.entity(actor.id).anchor, { x: 5, y: 0 });
  assert.equal(world.entity(actor.id).state.mountId, undefined);
  assert.equal(mowerVisible(), true);
  assert.deepEqual(
    parked.events.find((event) => event.type === "music-state")?.data,
    { source: "mower", track: null },
  );
});

test("双人分别驾驶时，第一人上车和最后一人停车才切换驾驶音乐", () => {
  const world = new World({
    schemaVersion: 1,
    width: 4,
    height: 2,
    entities: [0, 1].flatMap((y) => [
      ...[0, 1, 3].map((x) => ({ type: "grass", variant: "ts-6-15", x, y })),
      { type: "bobby", x: 0, y, controller: y },
      { type: "mower", x: 1, y },
      { type: "mower-parking", x: 2, y },
    ]),
  });
  const drivers = world.query.entitiesWithFact("player");
  for (const driver of drivers) world.entities.require(driver.id).state = { gas: true };
  function drive(index) {
    const result = move(world, drivers[index].id, "right");
    assert.equal(result.moves[0].moved, true);
    return result.events.filter((event) => event.type === "music-state").map((event) => event.data.track);
  }
  assert.deepEqual(drive(0), ["mow"]);
  assert.deepEqual(drive(1), []);
  assert.deepEqual(drive(0), []);
  const second = world.entity(drivers[1].id);
  assert.deepEqual(world.entity(second.state.mountId).anchor, { x: 1, y: 1 });
  assert.deepEqual(drive(1), [null]);
});

test("常速驾驶碰碎石时人车停在原地，加速后才能破石通过", () => {
  const world = new World({
    schemaVersion: 1,
    width: 2,
    height: 1,
    entities: [
      { type: "grass", variant: "ts-10-1", x: 0, y: 0 },
      { type: "grass", variant: "ts-10-1", x: 1, y: 0 },
      { type: MapEntityTypeId.MOWER, x: 0, y: 0 },
      { type: MapEntityTypeId.CRUMBLY_ROCK, x: 1, y: 0 },
      { type: MapEntityTypeId.BOBBY, x: 0, y: 0, direction: "right" },
    ],
  });
  const actor = world.query.entitiesWithFact("player")[0];
  const mower = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.MOWER })[0];
  const rock = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.CRUMBLY_ROCK })[0];
  world.entities.require(actor.id).state = { mountId: mower.id };

  const blocked = move(world, actor.id, "right");
  assert.equal(blocked.moves[0].moved, false);
  assert.deepEqual(blocked.events, []);
  assert.deepEqual(world.entity(actor.id).anchor, { x: 0, y: 0 });
  assert.deepEqual(world.entity(mower.id).anchor, { x: 0, y: 0 });
  assert.deepEqual(world.entity(rock.id).anchor, { x: 1, y: 0 });

  world.entities.require(actor.id).state = {
    ...world.entity(actor.id).state,
    speedBoost: { direction: "right", phase: "full" },
  };

  const result = move(world, actor.id, "right");
  assert.equal(result.moves[0].moved, true);
  assert.equal(world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.CRUMBLY_ROCK }).length, 0);
  assert.ok(
    result.events.some((event) => event.type === "crumbly-rock-smashed"),
  );
});

test("割 High Grass 使用 mow.png 第一行前四帧", () => {
  const world = new World(
    {
      schemaVersion: 1,
      width: 2,
      height: 1,
      entities: [
        { type: "grass", variant: "ts-10-1", x: 0, y: 0 },
        { type: "grass", variant: "ts-10-1", x: 1, y: 0 },
        { type: MapEntityTypeId.MOWER, x: 0, y: 0 },
        { type: MapEntityTypeId.HIGH_GRASS, x: 1, y: 0 },
        { type: MapEntityTypeId.BOBBY, x: 0, y: 0, direction: "right" },
      ],
    },
    { motionDurationMs: 0 },
  );
  const actor = world.query.entitiesWithFact("player")[0];
  const mower = world.query.entitiesMatching({
    kind: "type",
    value: MapEntityTypeId.MOWER,
  })[0];
  world.entities.require(actor.id).state = { mountId: mower.id };

  const result = move(world, actor.id, "right");
  const visual = new VisualRuntime(createBuiltinVisualRegistry(), 48);
  const start = { frame: 1, nowMs: 1000, deltaMs: 0 };
  visual.consumeWorldDeltas(world, result.deltas, start, {
    motionDuration: () => 0,
    stationaryDeathDurationMs: 0,
  });
  visual.update(start, "linear");
  const effect = visual.scene(world).effect.find(
    (item) => item.presence.entityId < 0,
  );
  assert.ok(effect);
  assert.deepEqual(effect.composition.layers[0], {
    kind: "image",
    asset: "bobby-speed-trail",
    frameColumns: 5,
    frameRows: 2,
    frameIndex: 0,
    anchor: "bottom",
    offsetY: -12,
  });
});

test("Mower cannot complete an Exit reach condition", () => {
  const world = new World({
    schemaVersion: 1,
    width: 2,
    height: 1,
    entities: [
      { type: "grass", variant: "ts-10-1", x: 0, y: 0 },
      { type: MapEntityTypeId.EXIT, x: 1, y: 0 },
      { type: MapEntityTypeId.MOWER, x: 0, y: 0 },
      { type: MapEntityTypeId.BOBBY, x: 0, y: 0, direction: "right" },
    ],
    rules: { win: { type: "exit" } },
  });
  const actor = world.query.entitiesWithFact("player")[0];
  const mower = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.MOWER })[0];
  world.entities.require(actor.id).state = { mountId: mower.id };

  assert.equal(move(world, actor.id, "right").moves[0].moved, true);
  assert.equal(world.completed, false);
});
