import test from "node:test";
import assert from "node:assert/strict";
import {
  MOVEMENT,
  resolveActionMovementCadenceMs,
} from "../../../engine/dist/entities/movement/MovementTuning.js";

test("移动参数保留各对象的独立调节点和原版实测基准", () => {
  assert.deepEqual(MOVEMENT, {
    bobby: { cellMs: 350 },
    speed: { cellMs: 175, quantizeActionMotion: true, continuationCells: 3 },
    flight: { cellMs: 208, quantizeActionMotion: true },
    shovel: { durationMs: 992 },
    windmill: { rangeCells: 3 },
    cloud: { cellMs: 416, quantizeActionMotion: true },
    leaf: {
      normal: { cellMs: 416, quantizeActionMotion: true },
      waterfall: { cellMs: 208, quantizeActionMotion: true },
    },
    fireball: {
      cellMs: 208,
      frameMs: 104,
      terminalMs: 104,
      quantizeActionMotion: true,
    },
    bean: { segmentMs: 416 },
  });
});

test("启用量化的 Entity 在不同 World Hz 下连续 100 段只保留一拍内误差", () => {
  const movements = [
    MOVEMENT.speed,
    MOVEMENT.cloud,
    MOVEMENT.leaf.normal,
    MOVEMENT.leaf.waterfall,
    MOVEMENT.flight,
    MOVEMENT.fireball,
  ];

  for (const movement of movements) {
    for (const hz of [30, 60, 120]) {
      const stepMs = 1000 / hz;
      const action = { id: 1, kind: "cadence-test", state: {} };
      let durationMs = 0;
      for (let cell = 0; cell < 100; cell += 1) {
        durationMs += resolveActionMovementCadenceMs(
          action,
          movement,
          stepMs,
        );
      }
      const expectedMs = 100 * movement.cellMs;
      assert.ok(
        Math.abs(durationMs - expectedMs) <= stepMs + 0.01,
        `${movement.cellMs}ms at ${hz}Hz: expected ${expectedMs}, got ${durationMs}`,
      );
    }
  }
});
