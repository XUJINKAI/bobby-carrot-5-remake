import assert from "node:assert/strict";
import test from "node:test";
import { BehaviorRegistry } from "../../../engine/dist/world/behavior/BehaviorRegistry.js";
import { EntityRegistry } from "../../../engine/dist/world/entity/EntityRegistry.js";
import { World } from "../../support/engine/World.mjs";

function createWorld({ carry = false, boxX } = {}) {
  const entities = new EntityRegistry();
  const behaviors = new BehaviorRegistry();
  const touches = [];
  behaviors.register({
    id: "contact",
    onTouch({ actor }) {
      touches.push(actor.id);
    },
  });
  behaviors.register({
    id: "transport",
    planMovement({ actor, query, to }) {
      const rider = query.entitiesWithFact("player")[0];
      return {
        passage: "unrestricted",
        companions: [{
          entityId: rider.id,
          to,
          cause: { type: "carry", carrierId: actor.id },
        }],
      };
    },
  });
  entities.registerAll([
    { type: "floor", presenceFacts: ["walkable"] },
    { type: "wall", presenceFacts: ["blocking"], behaviors: ["contact"] },
    { type: "player", presenceFacts: ["player"] },
    { type: "carrier", presenceFacts: [], behaviors: ["transport"] },
    { type: "box", presenceFacts: ["blocking", "pushable"] },
  ]);
  const world = new World({
    schemaVersion: 1,
    width: 8,
    height: 1,
    entities: [
      ...Array.from({ length: 8 }, (_, x) => ({ type: "floor", x, y: 0 })),
      { type: "player", x: 2, y: 0 },
      { type: "player", x: boxX === undefined ? 6 : boxX + 1, y: 0 },
      { type: "wall", x: 7, y: 0 },
      ...(carry ? [{ type: "carrier", x: 2, y: 0 }] : []),
      ...(boxX === undefined ? [] : [{ type: "box", x: boxX, y: 0 }]),
    ],
  }, { entities, behaviors, motionDurationMs: 100 });
  const [actor, other] = world.query.entitiesWithFact("player");
  return { world, actor, other, touches };
}

const move = (actor, direction) => ({
  type: "move",
  actorId: actor.id,
  direction,
  cause: { type: "player-input" },
});

test("同一主体重复请求在触碰前一起拒绝，独立请求仍按原顺序结算", () => {
  const { world, actor, other, touches } = createWorld();
  const step = world.step({
    intents: [move(other, "right"), move(actor, "right"), move(other, "right")],
  });
  assert.deepEqual(touches, []);
  assert.deepEqual(step.moves.map((result) => result.passage.reason), [
    "participant-conflict", "passable", "participant-conflict",
  ]);
  assert.ok(step.moves.every((result) => !result.blocked));
  assert.deepEqual(step.motions.map((motion) => motion.entityId), [actor.id]);
  assert.equal(world.state.moves, 1);
  assert.equal(world.entity(other.id).anchor.x, 6);
  assert.equal(world.entity(actor.id).anchor.x, 3);
});

test("两人同时推同一个箱子，双方都收到参与者冲突", () => {
  const { world, actor, other } = createWorld({ boxX: 3 });
  const before = world.snapshot();
  const result = world.step({ intents: [move(actor, "right"), move(other, "left")] });
  assert.deepEqual(result.moves.map((item) => item.passage.reason), [
    "participant-conflict", "participant-conflict",
  ]);
  assert.deepEqual(world.snapshot(), before);
});

test("载体运动缺失时在提交位置和步数之前中止整笔事务", () => {
  const { world, actor, other } = createWorld();
  const before = world.snapshot();
  const passenger = {
    ...move(actor, "right"),
    cause: { type: "carry", carrierId: 100 },
  };
  assert.throws(() => world.step({
    intents: [move(other, "left"), passenger],
  }), /缺少载体运动/);
  assert.deepEqual(world.snapshot(), before);
});

for (const reverse of [false, true]) {
  test(`运行中的箱子不能再次被推，也不预留刚让出的格子（${reverse ? "逆序" : "正序"}）`, () => {
    const { world, actor, other } = createWorld({ boxX: 4 });
    const box = world.query.entitiesWithFact("pushable")[0];
    world.step({ intents: [move(box, "left")] });
    const intents = [move(actor, "right"), move(other, "left")];
    const step = world.step({ intents: reverse ? intents.reverse() : intents });
    assert.deepEqual(step.moves.map((item) => item.moved), reverse ? [true, false] : [false, true]);
    assert.equal(world.entity(box.id).anchor.x, 3);
    assert.equal(world.entity(other.id).anchor.x, 4);
  });

  for (const variant of ["主动移动", "载体携带", "推动箱子"]) {
    test(`${variant}与同一实体的另一次位移冲突时保持原状（${reverse ? "逆序" : "正序"}）`, () => {
      const carry = variant === "载体携带";
      const box = variant === "推动箱子";
      const { world, actor } = createWorld({ carry, boxX: box ? 3 : undefined });
      const get = (value) => world.query.entitiesMatching({ kind: "type", value })[0];
      const intents = [
        move(carry ? get("carrier") : actor, "right"),
        move(box ? get("box") : actor, box ? "right" : "left"),
      ];
      const before = world.snapshot();
      const step = world.step({ intents: reverse ? intents.reverse() : intents });
      assert.deepEqual(step.moves.map((result) => result.passage.reason), [
        "participant-conflict", "participant-conflict",
      ]);
      assert.deepEqual(step.motions, []);
      assert.deepEqual(world.snapshot(), before);
    });
  }
}
