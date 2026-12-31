import assert from "node:assert/strict";
import test from "node:test";
import { MapEntityTypeId as Type } from "@bobby/model";
import { World } from "../support/engine/World.mjs";

const portal = (x) => ({ type: Type.PORTAL, x, y: 0, channel: "a", color: "blue" });

// 用角色独立步速区分继承入格节拍与误用默认步速。所有路径只输入一次向右。
function trace(hz, objects, inventory = {}) {
  const width = 10;
  const world = new World({
    schemaVersion: 1,
    width,
    height: 1,
    entities: [
      ...Array.from({ length: width }, (_, x) => ({
        type: Type.GRASS,
        variant: "ts-10-1",
        x,
        y: 0,
      })),
      ...objects,
      { type: Type.BOBBY, x: 0, y: 0, direction: "right" },
    ],
  });
  const actorId = world.query.entitiesWithFact("player")[0].id;
  world.entities.require(actorId).state = { ...inventory, locomotionMoveMs: 266 };
  const entry = world.step({
    intents: [{ type: "move", actorId, direction: "right", cause: { type: "player-input" } }],
  });
  assert.equal(entry.moves[0].moved, true);
  const events = [];
  const motions = [];
  const attempts = [];
  for (let tick = 1; tick <= hz * 8; tick++) {
    const result = world.update({ tick, stepMs: 1000 / hz });
    events.push(...result.events.map((event) => event.type));
    for (const move of result.moves) {
      if (move.actorId === actorId) attempts.push([move.to.x, move.moved]);
    }
    for (const motion of result.motions) {
      if (motion.entityId === actorId)
        motions.push([motion.from.x, motion.to.x, motion.cause.mechanism, motion.durationMs]);
    }
    if (!world.isInputBlockedFor(actorId))
      return { attempts, events, motions, x: world.entity(actorId).anchor.x };
  }
  assert.fail(`${hz}Hz 下续行未结束`);
}

for (const hz of [30, 60, 120]) {
  test(`Portal 出口续行进入冰面后沿用入格速度（${hz}Hz）`, () => {
    const result = trace(hz, [portal(1), portal(4), { type: Type.ICE, x: 5, y: 0 }]);
    assert.deepEqual(result.motions, [
      [4, 5, "portal", 266],
      [5, 6, "ice", 266],
    ]);
    assert.equal(result.x, 6);
  });

  test(`降落续行进入冰面后继承角色步速（${hz}Hz）`, () => {
    const result = trace(hz, [
      { type: Type.WHIRLWIND, x: 1, y: 0 },
      { type: Type.LANDING, x: 3, y: 0 },
      { type: Type.ICE, x: 4, y: 0 },
    ], { kite: true });
    assert.deepEqual(result.motions.map((motion) => motion[2]), [
      "flight", "flight", "flight-landing", "ice",
    ]);
    assert.deepEqual(result.motions.slice(-2), [
      [3, 4, "flight-landing", 266],
      [4, 5, "ice", 266],
    ]);
    assert.equal(result.x, 5);
  });

  test(`Portal 出口遇雪只启动一次铲雪并重试一次（${hz}Hz）`, () => {
    const result = trace(hz, [
      portal(1), portal(4), { type: Type.SNOW, x: 5, y: 0 },
    ], { shovel: true });
    assert.deepEqual(result.attempts, [[5, false], [5, true]]);
    assert.deepEqual(result.events.filter((event) => event.startsWith("shovel")), [
      "shovel-started", "shovel",
    ]);
    assert.equal(result.x, 5);
  });
}
