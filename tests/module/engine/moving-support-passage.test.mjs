import test from "node:test";
import assert from "node:assert/strict";
import { MapEntityTypeId } from "@bobby/model";
import { MOVEMENT } from "../../../engine/dist/entities/movement/MovementTuning.js";
import { CommandQueue } from "../../../engine/dist/world/behavior/CommandQueue.js";
import { World } from "../../support/engine/World.mjs";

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

test("Leaf stops before an occupied water cell", () => {
  const world = new World({
    schemaVersion: 1,
    width: 3,
    height: 1,
    entities: [
      { type: "grass", variant: "ts-10-1", x: 0, y: 0 },
      { type: MapEntityTypeId.WATER, x: 1, y: 0 },
      { type: MapEntityTypeId.WATER, x: 2, y: 0 },
      { type: MapEntityTypeId.LEAF, x: 1, y: 0 },
      { type: MapEntityTypeId.CRUMBLY_ROCK, x: 2, y: 0 },
      { type: MapEntityTypeId.BOBBY, x: 0, y: 0, direction: "right" },
    ],
  });
  const bobby = world.query.entitiesWithFact("player")[0];
  const leaf = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.LEAF })[0];

  assert.equal(move(world, bobby.id, "right").moves[0].moved, true);
  world.update({ tick: 1, stepMs: MOVEMENT.cloud.cellMs });

  assert.deepEqual(world.entity(leaf.id).anchor, { x: 1, y: 0 });
  assert.equal(world.entity(leaf.id).state?.moving, false);
  assert.equal(world.actions.active.length, 0);
});

test("Leaf 可经过覆盖水面的 Beanstalk", () => {
  const world = new World({
    schemaVersion: 1,
    width: 3,
    height: 1,
    entities: [
      { type: MapEntityTypeId.WATER, x: 0, y: 0 },
      { type: MapEntityTypeId.WATER, x: 1, y: 0 },
      { type: MapEntityTypeId.WATER, x: 2, y: 0 },
      { type: MapEntityTypeId.TIDE, x: 0, y: 0, direction: "right" },
      { type: MapEntityTypeId.LEAF, x: 0, y: 0, stackOrder: 1 },
      { type: MapEntityTypeId.BEANSTALK, x: 1, y: 0, stackOrder: 1 },
    ],
  });
  const leaf = world.query.entitiesMatching({
    kind: "type",
    value: MapEntityTypeId.LEAF,
  })[0];

  world.update({ tick: 1, stepMs: 1 });
  world.update({ tick: 2, stepMs: MOVEMENT.cloud.cellMs });

  assert.deepEqual(world.entity(leaf.id).anchor, { x: 1, y: 0 });
  assert.equal(world.entity(leaf.id).state?.moving, true);
});

test("云朵起步时，正从同格飞过的 Bobby 仍按飞行方向前进", () => {
  const world = new World({
    schemaVersion: 1,
    width: 5,
    height: 4,
    entities: [
      ...[0, 1, 3, 4].map((x) => ({ type: "grass", variant: "ts-6-15", x, y: 2 })),
      { type: "bobby", x: 0, y: 2, stackOrder: 1 },
      { type: "whirlwind", x: 1, y: 2, stackOrder: 1 },
      { type: "landing", x: 3, y: 2, stackOrder: 1 },
      { type: "starfield", x: 2, y: 2, variant: "empty" },
      { type: "starfield", x: 2, y: 1, variant: "empty" },
      { type: "cloud", x: 2, y: 2, color: "red", stackOrder: 1 },
      { type: "windmill", x: 2, y: 3, direction: "up" },
      { type: "wind-switch", x: 1, y: 3, direction: "up", active: true },
    ],
  });
  const actor = world.query.entitiesWithFact("player")[0];
  const cloud = world.query.entitiesWithFact("moving-platform")[0];
  world.entities.require(actor.id).state = { kite: true };
  assert.ok(move(world, actor.id, "right").moves[0].moved);
  const stepMs = MOVEMENT.flight.cellMs;
  world.update({ tick: 1, stepMs });
  assert.deepEqual(world.entity(actor.id).anchor, world.entity(cloud.id).anchor);
  const crossing = world.update({ tick: 2, stepMs });
  assert.deepEqual(crossing.moves.map((step) => step.moved), [true, true]);
  assert.deepEqual(world.entity(cloud.id).anchor, { x: 2, y: 1 });
  assert.deepEqual(world.entity(actor.id).anchor, { x: 3, y: 2 });
  assert.equal(world.entity(actor.id).state.flying, true);
  world.update({ tick: 3, stepMs });
  assert.deepEqual(world.entity(actor.id).anchor, { x: 4, y: 2 });
  assert.equal(world.entity(actor.id).state.flying, false);
});

test("Cloud stops before Plank but may enter Cloud Grid infrastructure", () => {
  const world = new World({
    schemaVersion: 1,
    width: 4,
    height: 1,
    entities: [
      { type: MapEntityTypeId.STARFIELD, x: 0, y: 0, variant: "large-star" },
      { type: MapEntityTypeId.STARFIELD, x: 1, y: 0, variant: "large-star" },
      { type: MapEntityTypeId.STARFIELD, x: 2, y: 0, variant: "large-star" },
      { type: MapEntityTypeId.STARFIELD, x: 3, y: 0, variant: "large-star" },
      { type: MapEntityTypeId.WINDMILL, x: 0, y: 0, direction: "right" },
      {
        type: MapEntityTypeId.WIND_SWITCH,
        x: 0,
        y: 0,
        direction: "right",
        active: true,
      },
      { type: MapEntityTypeId.CLOUD, x: 1, y: 0, color: "red" },
      { type: MapEntityTypeId.PLANK, x: 2, y: 0 },
      { type: MapEntityTypeId.CLOUD_PARKING, x: 3, y: 0, color: "red" },
    ],
  });

  world.update({ tick: 1, stepMs: 1 });
  const cloud = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.CLOUD })[0];
  world.update({ tick: 2, stepMs: MOVEMENT.cloud.cellMs });

  assert.deepEqual(world.entity(cloud.id).anchor, { x: 1, y: 0 });
  assert.equal(world.entity(cloud.id).state?.moving, false);
});

test("Cloud Grid does not count as support occupancy", () => {
  const world = new World({
    schemaVersion: 1,
    width: 3,
    height: 1,
    entities: [
      { type: MapEntityTypeId.STARFIELD, x: 0, y: 0, variant: "large-star" },
      { type: MapEntityTypeId.STARFIELD, x: 1, y: 0, variant: "large-star" },
      { type: MapEntityTypeId.STARFIELD, x: 2, y: 0, variant: "large-star" },
      { type: MapEntityTypeId.WINDMILL, x: 0, y: 0, direction: "right" },
      {
        type: MapEntityTypeId.WIND_SWITCH,
        x: 0,
        y: 0,
        direction: "right",
        active: true,
      },
      { type: MapEntityTypeId.CLOUD, x: 1, y: 0, color: "red" },
      { type: MapEntityTypeId.CLOUD_PARKING, x: 2, y: 0, color: "red" },
    ],
  });

  world.update({ tick: 1, stepMs: 1 });
  const cloud = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.CLOUD })[0];
  world.update({ tick: 2, stepMs: MOVEMENT.cloud.cellMs });

  assert.deepEqual(world.entity(cloud.id).anchor, { x: 2, y: 0 });
});

test("Wind 推动的同向 Cloud 在前方 Cloud 停下后保持分格", () => {
  const world = new World(
    {
      schemaVersion: 1,
      width: 4,
      height: 1,
      entities: [
        ...[0, 1, 2, 3].map((x) => ({
          type: MapEntityTypeId.STARFIELD,
          x,
          y: 0,
          variant: "large-star",
        })),
        { type: MapEntityTypeId.WINDMILL, x: 0, y: 0, direction: "right" },
        {
          type: MapEntityTypeId.WIND_SWITCH,
          x: 0,
          y: 0,
          direction: "right",
          active: true,
        },
        { type: MapEntityTypeId.CLOUD, x: 1, y: 0, color: "red" },
        { type: MapEntityTypeId.CLOUD, x: 2, y: 0, color: "purple" },
      ],
    },
    { motionDurationMs: 350 },
  );
  const clouds = world.query.entitiesMatching({
    kind: "type",
    value: MapEntityTypeId.CLOUD,
  });

  for (let tick = 1; tick <= 50; tick += 1)
    world.update({ tick, stepMs: 50 });

  assert.deepEqual(world.entity(clouds[0].id).anchor, { x: 2, y: 0 });
  assert.deepEqual(world.entity(clouds[1].id).anchor, { x: 3, y: 0 });
});

for (const { stop, endY, obstacles, reverseOrder } of [
  { stop: "地图边界", endY: 11, obstacles: [] },
  {
    stop: "同色停靠点",
    endY: 8,
    obstacles: [{ type: "cloud-parking", x: 0, y: 8, color: "purple" }],
    reverseOrder: true,
  },
  {
    stop: "逆风区前一格",
    endY: 7,
    obstacles: [
      { type: "windmill", x: 0, y: 11, direction: "up" },
      { type: "wind-switch", x: 0, y: 11, direction: "up", active: true },
    ],
  },
]) {
  test(`双云离开风区后持续跟随，前云到达${stop}时相邻停下`, () => {
    for (const hz of [30, 60, 120]) {
      const clouds = [
        { type: "cloud", x: 0, y: 1, color: "green", stackOrder: 1 },
        { type: "cloud", x: 0, y: 2, color: "purple", stackOrder: 1 },
      ];
      const world = new World({
        schemaVersion: 1,
        width: 1,
        height: 12,
        entities: [
          ...Array.from({ length: 12 }, (_, y) => ({
            type: "starfield", x: 0, y, variant: "large-star",
          })),
          { type: "windmill", x: 0, y: 0, direction: "down" },
          { type: "wind-switch", x: 0, y: 0, direction: "down", active: true },
          ...obstacles,
          ...(reverseOrder ? clouds.reverse() : clouds),
        ],
      });
      const [rear, front] = [...world.query.entitiesWithFact("moving-platform")]
        .sort((left, right) => left.anchor.y - right.anchor.y);
      const visited = [];
      for (let tick = 1; tick <= 5 * hz; tick += 1) {
        const result = world.update({ tick, stepMs: 1000 / hz });
        for (const motion of result.motions) {
          if (motion.entityId === rear.id) visited.push(motion.to.y);
        }
        const leading = world.entity(front.id);
        const following = world.entity(rear.id);
        assert.ok(leading.anchor.y > following.anchor.y);
        const frontY = world.movement.motions.poseFor(front.id, leading.anchor).y;
        const rearY = world.movement.motions.poseFor(rear.id, following.anchor).y;
        assert.ok(Math.abs(frontY - rearY - 1) < 1e-9);
        if (following.anchor.y > 3 && following.anchor.y < endY - 1)
          assert.equal(following.state.moving, true, `${hz}Hz 第 ${tick} 拍`);
      }
      assert.deepEqual(visited, Array.from({ length: endY - 2 }, (_, i) => i + 2));
      assert.equal(world.entity(front.id).anchor.y, endY);
      assert.equal(world.entity(rear.id).anchor.y, endY - 1);
      assert.equal(world.entity(front.id).state.moving, false);
      assert.equal(world.entity(rear.id).state.moving, false);
    }
  });
}

// 40-6 的拐角在左风区外。前云转向后，后云只能靠惯性进入拐角。
function cornerWorld(type, frontX) {
  const lane = [
    ...Array.from({ length: 6 }, (_, i) => ({ x: i + 1, y: 3 })),
    ...Array.from({ length: 3 }, (_, y) => ({ x: 1, y })),
  ];
  const path = type === "cloud" ? [
    ...lane.map((cell) => ({ ...cell, type: "starfield", variant: "empty" })),
    { type: "windmill", x: 7, y: 3, direction: "left" },
    { type: "wind-switch", x: 7, y: 3, direction: "left", active: true },
    { type: "windmill", x: 1, y: 4, direction: "up" },
    { type: "wind-switch", x: 1, y: 4, direction: "up", active: true },
  ] : lane.map(({ x, y }) => {
    if (y === 3 && x === 1) return { x, y, type: "tide", direction: "up" };
    if (x >= 4) return { x, y, type: "tide", direction: "left" };
    return { x, y, type: "water" };
  });
  return new World({
    schemaVersion: 1,
    width: 8,
    height: 5,
    entities: [
      ...path,
      { type, x: frontX, y: 3, stackOrder: 1 },
      { type, x: 6, y: 3, stackOrder: 1 },
    ],
  });
}

for (const type of ["cloud", "leaf"]) {
  for (const gap of [0, 1]) {
    const outcome = gap ? "相隔一格时依次转弯" : "紧跟时后方载体停在拐角前";
    test(`${type} ${outcome}，全程保持分格`, () => {
      for (const hz of [30, 60, 120]) {
        const world = cornerWorld(type, 5 - gap);
        const [front, rear] = world.query.entitiesWithFact("moving-platform")
          .toSorted((a, b) => a.anchor.x - b.anchor.x);
        const pose = (id) => world.movement.motions.poseFor(id, world.entity(id).anchor);
        for (let tick = 1; tick <= 5 * hz; tick++) {
          world.update({ tick, stepMs: 1000 / hz });
          const a = pose(front.id);
          const b = pose(rear.id);
          const distance = Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
          assert.ok(distance >= 1 - 1e-9, `${hz}Hz 第 ${tick} 拍载体发生重叠`);
        }
        assert.deepEqual(pose(front.id), { x: 1, y: 0 });
        assert.deepEqual(pose(rear.id), gap ? { x: 1, y: 1 } : { x: 2, y: 3 });
        assert.equal(world.entity(rear.id).state.moving, false);
      }
    });
  }
}

test("Cloud 可经过天空中的 Carrot，并在转向受阻后沿原方向续行", () => {
  const entities = [];
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 4; x += 1)
      entities.push({ type: MapEntityTypeId.STARFIELD, x, y, variant: "large-star" });
  }
  entities.push(
    { type: MapEntityTypeId.WINDMILL, x: 0, y: 1, direction: "right" },
    { type: MapEntityTypeId.WIND_SWITCH, x: 0, y: 1, direction: "right", active: true },
    { type: MapEntityTypeId.WINDMILL, x: 2, y: 3, direction: "up" },
    { type: MapEntityTypeId.WIND_SWITCH, x: 2, y: 3, direction: "up", active: true },
    { type: MapEntityTypeId.CLOUD, x: 1, y: 1, color: "red" },
    { type: MapEntityTypeId.CARROT, x: 2, y: 1 },
    { type: MapEntityTypeId.PLANK, x: 2, y: 0 },
  );
  const world = new World({ schemaVersion: 1, width: 4, height: 4, entities });
  const cloud = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.CLOUD })[0];

  world.update({ tick: 1, stepMs: 1 });
  world.update({ tick: 2, stepMs: MOVEMENT.cloud.cellMs });
  assert.deepEqual(world.entity(cloud.id).anchor, { x: 2, y: 1 });
  world.update({ tick: 3, stepMs: MOVEMENT.cloud.cellMs });
  assert.deepEqual(world.entity(cloud.id).anchor, { x: 3, y: 1 });
});

test("Cloud 在交叉风区逐个尝试可通行的风向", () => {
  const entities = [];
  for (let y = 0; y < 5; y += 1) {
    for (let x = 0; x < 5; x += 1)
      entities.push({ type: MapEntityTypeId.STARFIELD, x, y, variant: "large-star" });
  }
  entities.push(
    { type: MapEntityTypeId.WINDMILL, x: 2, y: 4, direction: "up" },
    { type: MapEntityTypeId.WIND_SWITCH, x: 2, y: 4, direction: "up", active: true },
    { type: MapEntityTypeId.WINDMILL, x: 4, y: 2, direction: "left" },
    { type: MapEntityTypeId.WIND_SWITCH, x: 4, y: 2, direction: "left", active: true },
    { type: MapEntityTypeId.PLANK, x: 2, y: 1 },
    { type: MapEntityTypeId.CLOUD, x: 2, y: 2, color: "red" },
  );
  const world = new World({ schemaVersion: 1, width: 5, height: 5, entities });
  const cloud = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.CLOUD })[0];

  world.update({ tick: 1, stepMs: 1 });
  world.update({ tick: 2, stepMs: MOVEMENT.cloud.cellMs });
  assert.deepEqual(world.entity(cloud.id).anchor, { x: 1, y: 2 });
});

test("Cloud 进入交叉风区时独立检查逆风", () => {
  const entities = [];
  for (let y = 0; y < 4; y += 1) {
    for (let x = 0; x < 6; x += 1)
      entities.push({ type: MapEntityTypeId.STARFIELD, x, y, variant: "large-star" });
  }
  entities.push(
    { type: MapEntityTypeId.WINDMILL, x: 0, y: 1, direction: "right" },
    { type: MapEntityTypeId.WIND_SWITCH, x: 0, y: 1, direction: "right", active: true },
    { type: MapEntityTypeId.WINDMILL, x: 2, y: 3, direction: "up" },
    { type: MapEntityTypeId.WIND_SWITCH, x: 2, y: 3, direction: "up", active: true },
    { type: MapEntityTypeId.WINDMILL, x: 5, y: 1, direction: "left" },
    { type: MapEntityTypeId.WIND_SWITCH, x: 5, y: 1, direction: "left", active: true },
    { type: MapEntityTypeId.CLOUD, x: 1, y: 1, color: "red" },
  );
  const world = new World({ schemaVersion: 1, width: 6, height: 4, entities });
  const cloud = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.CLOUD })[0];

  world.update({ tick: 1, stepMs: 1 });
  world.update({ tick: 2, stepMs: MOVEMENT.cloud.cellMs });
  assert.deepEqual(world.entity(cloud.id).anchor, { x: 1, y: 1 });
});

test("初始位于潮流上的 Leaf 自动漂流，普通水面上的 Leaf 保持静止", () => {
  const world = new World({
    schemaVersion: 1,
    width: 4,
    height: 2,
    entities: [
      ...[0, 1, 2, 3].flatMap((x) => [
        { type: MapEntityTypeId.WATER, x, y: 0 },
        { type: MapEntityTypeId.WATER, x, y: 1 },
      ]),
      { type: MapEntityTypeId.TIDE, x: 1, y: 0, direction: "right" },
      { type: MapEntityTypeId.LEAF, x: 1, y: 0 },
      { type: MapEntityTypeId.LEAF, x: 1, y: 1 },
    ],
  });
  const leaves = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.LEAF });

  world.update({ tick: 1, stepMs: 1 });
  assert.equal(world.actions.active.length, 1);
  world.update({ tick: 2, stepMs: MOVEMENT.cloud.cellMs });
  assert.deepEqual(world.entity(leaves[0].id).anchor, { x: 2, y: 0 });
  assert.deepEqual(world.entity(leaves[1].id).anchor, { x: 1, y: 1 });
});

test("Tide 推动的 Leaf 会被刚刚停下的同向 Leaf 阻挡", () => {
  const world = new World(
    {
      schemaVersion: 1,
      width: 4,
      height: 1,
      entities: [
        ...[0, 1, 2, 3].map((x) => ({
          type: MapEntityTypeId.WATER,
          x,
          y: 0,
        })),
        { type: MapEntityTypeId.TIDE, x: 0, y: 0, direction: "right" },
        { type: MapEntityTypeId.LEAF, x: 0, y: 0, stackOrder: 1 },
        { type: MapEntityTypeId.LEAF, x: 1, y: 0, stackOrder: 1 },
        { type: MapEntityTypeId.BOBBY, x: 0, y: 0, stackOrder: 2 },
      ],
    },
    { motionDurationMs: 350 },
  );
  const actor = world.query.entitiesWithFact("player")[0];
  const leaves = world.query.entitiesMatching({
    kind: "type",
    value: MapEntityTypeId.LEAF,
  });

  assert.equal(move(world, actor.id, "right").moves[0].moved, true);
  for (let tick = 1; tick <= 50; tick += 1)
    world.update({ tick, stepMs: 50 });

  assert.deepEqual(world.entity(leaves[0].id).anchor, { x: 2, y: 0 });
  assert.deepEqual(world.entity(leaves[1].id).anchor, { x: 3, y: 0 });
  assert.equal(world.entity(leaves[0].id).state?.moving, false);
  assert.equal(world.entity(leaves[1].id).state?.moving, false);
});

test("Waterfall 上的快速 Leaf 接触慢速 Leaf 后继承节奏并保持分格", () => {
  const world = new World(
    {
      schemaVersion: 1,
      width: 1,
      height: 6,
      entities: [
        { type: MapEntityTypeId.WATERFALL, x: 0, y: 0, variant: "top" },
        { type: MapEntityTypeId.WATERFALL, x: 0, y: 1, variant: "middle" },
        { type: MapEntityTypeId.WATERFALL, x: 0, y: 2, variant: "bottom" },
        { type: MapEntityTypeId.WATER, x: 0, y: 3 },
        { type: MapEntityTypeId.WATER, x: 0, y: 4 },
        { type: MapEntityTypeId.WATER, x: 0, y: 5 },
        { type: MapEntityTypeId.LEAF, x: 0, y: 2, stackOrder: 1 },
        { type: MapEntityTypeId.LEAF, x: 0, y: 3, stackOrder: 1 },
        { type: MapEntityTypeId.BOBBY, x: 0, y: 2, stackOrder: 2 },
      ],
    },
    { motionDurationMs: 350 },
  );
  const actor = world.query.entitiesWithFact("player")[0];
  const leaves = world.query.entitiesMatching({
    kind: "type",
    value: MapEntityTypeId.LEAF,
  });
  let leadingCadenceMs;
  let followingCadenceMs;
  let followingStartProgress;
  let sawSharedTimeline = false;

  assert.equal(move(world, actor.id, "down").moves[0].moved, true);
  for (let tick = 1; tick <= 60; tick += 1) {
    const result = world.update({ tick, stepMs: 50 });
    for (const motion of result.motions) {
      if (motion.entityId === leaves[1].id && motion.from.y === 3)
        leadingCadenceMs = motion.durationMs;
      if (motion.entityId === leaves[0].id && motion.from.y === 2) {
        followingCadenceMs = motion.durationMs;
        followingStartProgress = motion.progress;
      }
    }
    const followingMotion = world.query.motionForEntity(leaves[0].id);
    const leadingMotion = world.query.motionForEntity(leaves[1].id);
    if (followingStartProgress !== undefined && leadingMotion)
      assert.equal(world.entity(leaves[0].id).state?.moving, true);
    if (followingMotion && leadingMotion) {
      sawSharedTimeline = true;
      assert.equal(followingMotion.durationMs, leadingMotion.durationMs);
      assert.equal(followingMotion.progress, leadingMotion.progress);
      const followingPose = world.movement.motions.poseFor(
        leaves[0].id,
        world.entity(leaves[0].id).anchor,
      );
      const leadingPose = world.movement.motions.poseFor(
        leaves[1].id,
        world.entity(leaves[1].id).anchor,
      );
      assert.ok(Math.abs(leadingPose.y - followingPose.y - 1) < 1e-9);
    }
    const occupiedCells = new Set(
      leaves.map((leaf) => {
        const anchor = world.entity(leaf.id).anchor;
        return `${anchor.x},${anchor.y}`;
      }),
    );
    assert.equal(occupiedCells.size, 2, `tick ${tick}`);
  }

  assert.equal(sawSharedTimeline, true);
  assert.equal(followingCadenceMs, leadingCadenceMs);
  assert.ok(followingStartProgress > 0);
  assert.deepEqual(
    leaves.map((leaf) => world.entity(leaf.id).anchor.y).sort((a, b) => a - b),
    [4, 5],
  );
  assert.deepEqual(world.entity(actor.id).anchor, { x: 0, y: 5 });
});

test("Leaf 顺流改向受阻时沿原方向续行", () => {
  const world = new World({
    schemaVersion: 1,
    width: 4,
    height: 3,
    entities: [
      { type: "grass", variant: "ts-10-1", x: 0, y: 1 },
      ...[1, 2, 3].map((x) => ({ type: MapEntityTypeId.WATER, x, y: 1 })),
      { type: MapEntityTypeId.WATER, x: 2, y: 0 },
      { type: MapEntityTypeId.TIDE, x: 2, y: 1, direction: "up" },
      { type: MapEntityTypeId.FENCE, variant: "ts-16-10", x: 2, y: 0 },
      { type: MapEntityTypeId.LEAF, x: 1, y: 1 },
      { type: MapEntityTypeId.BOBBY, x: 0, y: 1, direction: "right" },
    ],
  });
  const actor = world.query.entitiesWithFact("player")[0];
  const leaf = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.LEAF })[0];

  assert.equal(move(world, actor.id, "right").moves[0].moved, true);
  for (let tick = 1; tick <= 3; tick += 1)
    world.update({ tick, stepMs: MOVEMENT.cloud.cellMs });
  assert.deepEqual(world.entity(leaf.id).anchor, { x: 3, y: 1 });
});

test("Leaf 的 Waterfall 改向受阻时沿原方向保持普通 cadence", () => {
  const world = new World({
    schemaVersion: 1,
    width: 5,
    height: 3,
    entities: [
      ...[0, 1, 2, 4].map((x) => ({
        type: MapEntityTypeId.WATER,
        x,
        y: 2,
      })),
      { type: MapEntityTypeId.WATERFALL, x: 3, y: 2, variant: "bottom" },
      { type: MapEntityTypeId.LEAF, x: 0, y: 2, stackOrder: 1 },
      { type: MapEntityTypeId.LEAF, x: 1, y: 2, stackOrder: 1 },
      { type: MapEntityTypeId.BOBBY, x: 0, y: 2, stackOrder: 2 },
    ],
  });
  const actor = world.query.entitiesWithFact("player")[0];
  const leaf = world.query.entitiesMatching({
    kind: "type",
    value: MapEntityTypeId.LEAF,
  })[1];
  let enteringWaterfallDuration;
  let fallbackDuration;

  assert.equal(move(world, actor.id, "right").moves[0].moved, true);
  for (let tick = 1; tick <= 60; tick += 1) {
    const result = world.update({ tick, stepMs: 50 });
    for (const motion of result.motions) {
      if (motion.entityId !== leaf.id) continue;
      if (motion.from.x === 2 && motion.to.x === 3)
        enteringWaterfallDuration = motion.durationMs;
      if (motion.from.x === 3 && motion.to.x === 4) {
        fallbackDuration = motion.durationMs;
        assert.equal(motion.direction, "right");
      }
    }
  }

  assert.ok(enteringWaterfallDuration > 0);
  assert.ok(
    Math.abs(fallbackDuration - MOVEMENT.leaf.normal.cellMs) <
      Math.abs(fallbackDuration - MOVEMENT.leaf.waterfall.cellMs),
  );
  assert.deepEqual(world.entity(leaf.id).anchor, { x: 4, y: 2 });
});

for (const upstream of [
  { type: "waterfall", variant: "middle" },
  { type: "water", variant: "still" },
]) {
  test(`从浮板向上登叶后沿瀑布向下漂流，上方地形为 ${upstream.type}`, () => {
    const world = new World({
      schemaVersion: 1,
      width: 2,
      height: 4,
      entities: [
        { ...upstream, x: 1, y: 0 },
        { type: "waterfall", variant: "bottom", x: 1, y: 1 },
        { type: "leaf", x: 1, y: 1, stackOrder: 1 },
        { type: "water", x: 1, y: 2 },
        { type: "plank", x: 1, y: 2, stackOrder: 1 },
        { type: "water", x: 1, y: 3 },
        { type: "grass", variant: "ts-6-15", x: 0, y: 2 },
        { type: "bobby", x: 0, y: 2, stackOrder: 1 },
      ],
    }, { motionDurationMs: 350 });
    const actor = world.query.entitiesWithFact("player")[0];
    const leaf = world.query.entitiesWithFact("moving-platform")[0];
    assert.ok(move(world, actor.id, "right").moves[0].moved);
    for (let tick = 1; tick <= 7; tick += 1)
      world.update({ tick, stepMs: 50 });
    assert.deepEqual(world.entity(leaf.id).anchor, { x: 1, y: 1 });

    assert.ok(move(world, actor.id, "up").moves[0].moved);
    const motions = [];
    for (let tick = 8; tick <= 35; tick += 1) {
      const result = world.update({ tick, stepMs: 50 });
      motions.push(...result.motions.filter((motion) => motion.entityId === leaf.id));
    }
    assert.deepEqual(motions.map((motion) => motion.direction), ["down", "down"]);
    assert.ok(Math.abs(motions[0].durationMs - MOVEMENT.leaf.waterfall.cellMs) < 25);
    assert.ok(Math.abs(motions[1].durationMs - MOVEMENT.leaf.normal.cellMs) < 25);
    assert.deepEqual(world.entity(leaf.id).anchor, { x: 1, y: 3 });
    assert.deepEqual(world.entity(actor.id).anchor, world.entity(leaf.id).anchor);
    assert.equal(world.isInputBlockedFor(actor.id), false);
  });
}

test("横向登叶启动受阻后，荷叶恢复随流等待并载人漂流", () => {
  const world = new World({
    schemaVersion: 1,
    width: 2,
    height: 2,
    entities: [
      { type: "grass", variant: "ts-6-15", x: 0, y: 0 },
      { type: "bobby", x: 0, y: 0, stackOrder: 1 },
      { type: "tide", direction: "down", x: 1, y: 0 },
      { type: "leaf", x: 1, y: 0, stackOrder: 1 },
      { type: "water", x: 1, y: 1 },
    ],
  });
  const actor = world.query.entitiesWithFact("player")[0];
  const leaf = world.query.entitiesWithFact("moving-platform")[0];
  assert.ok(move(world, actor.id, "right").moves[0].moved);
  for (let tick = 1; tick <= 4; tick += 1)
    world.update({ tick, stepMs: MOVEMENT.leaf.normal.cellMs });
  assert.deepEqual(world.entity(leaf.id).anchor, { x: 1, y: 1 });
  assert.deepEqual(world.entity(actor.id).anchor, world.entity(leaf.id).anchor);
});

test("停在潮流上的 Leaf 会在前方清空后继续漂流", () => {
  const world = new World({
    schemaVersion: 1,
    width: 3,
    height: 1,
    entities: [
      { type: "grass", variant: "ts-10-1", x: 0, y: 0 },
      { type: MapEntityTypeId.WATER, x: 1, y: 0 },
      { type: MapEntityTypeId.WATER, x: 2, y: 0 },
      { type: MapEntityTypeId.TIDE, x: 1, y: 0, direction: "right" },
      { type: MapEntityTypeId.LEAF, x: 1, y: 0 },
      { type: MapEntityTypeId.PLANK, x: 2, y: 0 },
      { type: MapEntityTypeId.BOBBY, x: 0, y: 0, direction: "right" },
    ],
  });
  const actor = world.query.entitiesWithFact("player")[0];
  const leaf = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.LEAF })[0];
  const plank = world.query.entitiesMatching({ kind: "type", value: MapEntityTypeId.PLANK })[0];

  assert.equal(move(world, actor.id, "right").moves[0].moved, true);
  world.update({ tick: 1, stepMs: MOVEMENT.cloud.cellMs });
  assert.deepEqual(world.entity(leaf.id).anchor, { x: 1, y: 0 });
  assert.equal(world.actions.active.length, 1);

  const commands = new CommandQueue();
  commands.destroy(plank.id);
  world.committer.commit(commands, { worldTick: null, worldTimeMs: 0 });
  world.update({ tick: 2, stepMs: MOVEMENT.cloud.cellMs });
  assert.deepEqual(world.entity(leaf.id).anchor, { x: 2, y: 0 });
});

test("初始位于向左潮流上的 Leaf 前方受阻时原地等待", () => {
  const world = new World({
    schemaVersion: 1,
    width: 3,
    height: 1,
    entities: [
      { type: MapEntityTypeId.WATER, x: 0, y: 0 },
      { type: MapEntityTypeId.WATER, x: 1, y: 0 },
      { type: MapEntityTypeId.WATER, x: 2, y: 0 },
      { type: MapEntityTypeId.PLANK, x: 0, y: 0 },
      { type: MapEntityTypeId.TIDE, x: 1, y: 0, direction: "left" },
      { type: MapEntityTypeId.LEAF, x: 1, y: 0 },
    ],
  });
  const leaf = world.query.entitiesMatching({
    kind: "type",
    value: MapEntityTypeId.LEAF,
  })[0];
  const plank = world.query.entitiesMatching({
    kind: "type",
    value: MapEntityTypeId.PLANK,
  })[0];

  world.update({ tick: 1, stepMs: 1 });
  world.update({ tick: 2, stepMs: MOVEMENT.cloud.cellMs });
  assert.deepEqual(world.entity(leaf.id).anchor, { x: 1, y: 0 });
  assert.equal(world.entity(leaf.id).state?.moving, false);
  assert.equal(world.actions.active.length, 1);

  const commands = new CommandQueue();
  commands.destroy(plank.id);
  world.committer.commit(commands, { worldTick: null, worldTimeMs: 0 });
  world.update({ tick: 3, stepMs: MOVEMENT.cloud.cellMs });
  assert.deepEqual(world.entity(leaf.id).anchor, { x: 0, y: 0 });
});
