import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseLevelMap } from "@bobby/model";
import { GameplaySession } from "../../engine/dist/core/GameplaySession.js";
import { validateLevelPlayability } from "../../engine/dist/public.js";

function readMap(name) {
  const url = new URL(`../fixtures/movement/${name}.json`, import.meta.url);
  return parseLevelMap(JSON.parse(readFileSync(url, "utf8")));
}

// 每个方向只点按一次，等机关交还控制权再输入下一步。
function play(level, hz) {
  assert.deepEqual(validateLevelPlayability(level), []);
  const session = new GameplaySession({ timing: { worldHz: hz } });
  session.loadLevel(level);
  const { world } = session;
  const actor = world.query.entitiesWithFact("player")[0];
  return function press(direction) {
    const events = [];
    const motions = [];
    for (let tick = 0; tick < hz * 8; tick++) {
      const input = tick === 0 ? { moves: [{ direction, source: "external" }] } : {};
      const [{ result }] = session.advanceTicks(1, () => input);
      if (tick === 0) assert.equal(result.moves[0]?.moved, true);
      events.push(...result.events.map((event) => event.type));
      for (const motion of result.motions) {
        if (motion.cause.type !== "forced") continue;
        const { mechanism } = motion.cause;
        motions.push(mechanism);
        if (mechanism !== "leaf" && mechanism !== "cloud") continue;
        const passenger = result.motions.find((item) => item.entityId === actor.id);
        assert.ok(passenger, `${mechanism} 启动时应带上乘客`);
        assert.deepEqual(passenger.cause, { type: "carry", carrierId: motion.entityId });
        assert.deepEqual(passenger.to, motion.to);
        assert.equal(passenger.durationMs, motion.durationMs);
        assert.equal(world.entity(actor.id).state?.speedBoost, undefined);
      }
      if (world.completed || !world.isInputBlockedFor(actor.id)) {
        const { anchor, state } = world.entity(actor.id);
        assert.equal(state?.speedBoost, undefined);
        return { anchor, events, motions, completed: world.completed };
      }
    }
    assert.fail(`${hz}Hz 下向 ${direction} 移动后一直未恢复操作`);
  };
}

for (const hz of [30, 60, 120]) {
  test(`加速滑冰开风车后登云，随风经过异色停靠点并停在同色点（${hz}Hz）`, () => {
    const press = play(readMap("speed-cloud"), hz);
    const drift = press("up");
    assert.deepEqual(drift.motions, ["speed", "ice", "speed", "cloud", "cloud", "cloud"]);
    assert.deepEqual(drift.anchor, { x: 3, y: 1 });
    assert.deepEqual(drift.events, []);
    assert.equal(press("right").completed, true);
  });

  test(`加速登上静止云朵后等待手动下云（${hz}Hz）`, () => {
    const level = readMap("speed-cloud");
    const press = play(level, hz);
    const stop = press("down");
    assert.deepEqual(stop.motions, ["speed"]);
    assert.deepEqual(stop.anchor, { x: 1, y: 6 });
    assert.deepEqual(stop.events, []);
    assert.deepEqual(press("right").anchor, { x: 2, y: 6 });

    // 云前方换成天空，登云仍应正常停稳，保留加速会额外触发撞击。
    const bank = level.entities.find((entity) => entity.x === 2 && entity.y === 6);
    bank.type = "starfield";
    bank.variant = "empty";
    assert.deepEqual(play(level, hz)("down"), stop);
  });

  test(`加速滑冰登叶后随水流转向，靠岸后手动下叶（${hz}Hz）`, () => {
    const press = play(readMap("speed-leaf"), hz);
    const drift = press("up");
    assert.deepEqual(drift.motions, ["speed", "ice", "leaf", "leaf", "leaf", "leaf"]);
    assert.deepEqual(drift.anchor, { x: 5, y: 1 });
    assert.deepEqual(drift.events, []);
    assert.equal(press("right").completed, true);
  });

  test(`加速登叶后前方就是岸，停在叶上等下一次输入（${hz}Hz）`, () => {
    for (const upstream of [false, true]) {
      const level = readMap("speed-leaf");
      if (upstream) {
        const water = level.entities.findIndex((e) => e.type === "water" && e.y === 2);
        level.entities[water] = { type: "tide", x: 1, y: 2, direction: "left" };
      }
      const press = play(level, hz);
      const stop = press("down");
      assert.deepEqual(stop.motions, ["speed"]);
      assert.deepEqual(stop.anchor, { x: 1, y: 2 });
      assert.deepEqual(stop.events, []);
      assert.deepEqual(press("right").anchor, { x: 2, y: 2 });
    }
  });

  test(`加速起飞图：拾取风筝，飞越冰面和反向加速板后通关（${hz}Hz）`, () => {
    const press = play(readMap("speed-flight"), hz);
    assert.deepEqual(press("right").events, ["collect-kite"]);
    const flight = press("right");
    assert.deepEqual(flight.motions, ["speed", ...Array(7).fill("flight"), "flight-landing"]);
    assert.deepEqual(flight.anchor, { x: 11, y: 0 });
    assert.equal(press("right").completed, false);
    assert.equal(press("right").completed, true);
  });

  test(`加速传送图：蓝门接滑冰，停在终点前一格（${hz}Hz）`, () => {
    const press = play(readMap("speed-portal"), hz);
    const slide = press("up");
    assert.deepEqual(slide.events, ["teleport"]);
    assert.deepEqual(slide.motions, ["speed", "portal", "ice", "ice", "speed", "speed", "speed"]);
    assert.deepEqual(slide.anchor, { x: 12, y: 0 });
    assert.equal(press("right").completed, true);
  });

  test(`加速传送图：橙门出口和隔一格的加速撞击均只震动一次（${hz}Hz）`, () => {
    for (const gap of [0, 1]) {
      const level = readMap("speed-portal");
      if (gap) {
        const block = level.entities.find((entity) => entity.type === "ice-block");
        level.entities.push({ type: "grass", x: block.x, y: block.y, variant: "ts-6-15" });
        block.x += gap;
      }
      const press = play(level, hz);
      const collision = press("down");
      assert.deepEqual(collision.anchor, { x: 6 + gap, y: 2 });
      assert.deepEqual(collision.events, ["teleport", "speed-impact"]);
      assert.deepEqual(press("up").anchor, { x: 6 + gap, y: 1 });
    }
  });
}
