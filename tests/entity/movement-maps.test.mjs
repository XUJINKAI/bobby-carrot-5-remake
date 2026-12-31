import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseLevelMap } from "@bobby/model";
import { GameplaySession } from "../../engine/dist/core/GameplaySession.js";

function readMap(name) {
  const url = new URL(`../fixtures/movement/${name}.json`, import.meta.url);
  return parseLevelMap(JSON.parse(readFileSync(url, "utf8")));
}

// 每个方向只点按一次，等机关交还控制权再输入下一步。
function play(level, hz) {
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
        if (motion.cause.type === "forced") motions.push(motion.cause.mechanism);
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
