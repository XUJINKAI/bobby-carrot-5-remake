import assert from "node:assert/strict";
import test from "node:test";
import { MOVEMENT } from "../../engine/dist/entities/movement/MovementTuning.js";
import { World } from "../support/engine/World.mjs";

function createRun(tiles) {
  const entities = Array.from(tiles, (tile, x) => {
    if (tile === ">") return { type: "speed", x, y: 0, direction: "right" };
    if (tile === "~") return { type: "ice", x, y: 0 };
    if (tile === "#") return { type: "stump", x, y: 0 };
    return { type: "grass", x, y: 0, variant: "ts-6-15" };
  });
  entities.push({ type: "bobby", x: 0, y: 0, stackOrder: 1 });
  const world = new World({
    schemaVersion: 1,
    width: tiles.length,
    height: 1,
    entities,
  }, { motionDurationMs: 350 });
  const actorId = world.query.entitiesWithFact("player")[0].id;
  const result = world.step({
    intents: [{
      type: "move",
      actorId,
      direction: "right",
      cause: { type: "player-input" },
    }],
  });
  assert.ok(result.moves[0].moved);
  return { world, actorId };
}

function runToStop({ world, actorId }, hz = 60) {
  const moves = [];
  const events = [];
  for (let tick = 1; tick <= 3000; tick += 1) {
    const result = world.update({ tick, stepMs: 1000 / hz });
    events.push(...result.events.map((event) => event.type));
    const motions = result.motions.filter((motion) => motion.entityId === actorId);
    assert.ok(motions.length <= 1);
    for (const motion of motions) {
      moves.push({
        x: motion.to.x,
        tick,
        mechanism: motion.cause.mechanism,
        duration: motion.durationMs,
        phase: world.entity(actorId).state.speedBoost?.phase,
      });
    }
    if (!world.isInputBlockedFor(actorId)) {
      assert.equal(world.entity(actorId).state.speedBoost, undefined);
      return { moves, events, tick };
    }
  }
  assert.fail("滑行应在有限距离内停止");
}

test("加速进入冰面后持续快速滑行，撞停时只结算一次冲击", () => {
  for (const hz of [30, 60, 120]) {
    const run = createRun(".>" + "~".repeat(100) + "#");
    const { moves, events, tick } = runToStop(run, hz);
    assert.equal(moves.length, 100);
    assert.equal(moves[0].mechanism, "speed");
    assert.ok(moves.slice(1).every((move) => move.mechanism === "ice"));
    assert.ok(moves.every((move) => move.phase === "full"));
    const elapsed = (tick - moves[0].tick) * 1000 / hz;
    assert.ok(Math.abs(elapsed - moves.length * MOVEMENT.speed.cellMs) <= 1000 / hz);
    assert.equal(events.filter((event) => event === "speed-impact").length, 1);
    assert.equal(run.world.entity(run.actorId).anchor.x, 101);
  }
});

test("加速滑出冰面后按续行余量减速，普通滑冰在离冰后停止", () => {
  const accelerated = runToStop(createRun(".>~~....."));
  assert.deepEqual(accelerated.moves.map((move) => [move.x, move.mechanism, move.phase]), [
    [2, "speed", "full"],
    [3, "ice", "full"],
    [4, "ice", "full"],
    [5, "speed", "full"],
    [6, "speed", "full"],
    [7, "speed", "normal"],
  ]);
  assert.equal(accelerated.moves.at(-1).duration, 350);
  const ordinary = runToStop(createRun(".~~....."));
  assert.deepEqual(ordinary.moves.map((move) => move.x), [2, 3]);
  assert.ok(ordinary.moves.every((move) => move.phase === undefined));
  assert.ok(ordinary.moves.every((move) => move.duration === 350));
});

test("离板最后一格到达冰面时加速耗尽，按普通速度滑行", () => {
  const { moves } = runToStop(createRun(".>..~~...."));
  assert.deepEqual(moves.map((move) => move.phase), [
    "full", "full", "normal", undefined, undefined,
  ]);
  assert.equal(moves.at(-1).x, 6);
  assert.equal(moves.at(-1).duration, 350);
});

test("冰面接加速板再接冰面时逐格交接，恢复快照后续行一致", () => {
  const run = createRun(".~~>~~~#");
  const { world, actorId } = run;
  for (let tick = 1; tick <= 30; tick += 1)
    world.update({ tick, stepMs: 1000 / 60 });
  const snapshot = world.snapshot();
  const first = runToStop(run);
  assert.equal(world.entity(actorId).anchor.x, 6);
  assert.deepEqual(first.moves.map((move) => move.mechanism), [
    "ice", "speed", "ice", "ice",
  ]);
  world.restore(snapshot);
  assert.deepEqual(runToStop(run), first);
});

test("反复进出冰面只创建一个角色动作，结束后释放输入", () => {
  const { world, actorId } = createRun(".>~~>~~#");
  const starts = [];
  for (let tick = 1; tick <= 180; tick++) {
    const result = world.update({ tick, stepMs: 1000 / 60 });
    starts.push(...result.mutations.actionsStarted);
    const active = world.actions.active;
    if (active.length) {
      assert.equal(active.length, 1);
      assert.equal(active[0].kind, "bobby-movement");
      assert.equal(active[0].ownerEntityId, actorId);
      assert.equal(active[0].id, starts[0]);
    }
    if (!world.isInputBlockedFor(actorId)) break;
  }
  assert.equal(starts.length, 1);
  assert.equal(world.entity(actorId).anchor.x, 6);
  assert.equal(world.isInputBlockedFor(actorId), false);
  assert.deepEqual(world.actions.active, []);
});
