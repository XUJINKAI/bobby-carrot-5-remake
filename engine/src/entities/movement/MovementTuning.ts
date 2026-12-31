import type { RuntimeActionInstance } from "../../world/action/RuntimeAction.js";
import { quantizedActionCadenceMs } from "../../world/action/ActionDeadline.js";

// 两组基准分别对应原版实测与玩家操作调校，见 docs/reference/runtime-animation.md。
const ORIGINAL = { normalMs: 416, fastMs: 208 } as const;
const PLAYER = { normalMs: 350, fastMs: 175 } as const;

export interface ActionMovementCadence {
  readonly cellMs: number;
  readonly quantizeActionMotion: boolean;
}

function continuous(cellMs: number): ActionMovementCadence {
  return { cellMs, quantizeActionMotion: true };
}

function fireball(cellMs: number) {
  return {
    ...continuous(cellMs),
    frameMs: cellMs / 2,
    terminalMs: cellMs / 2,
  };
}

/** Ice 继承入格时长，载具共享驾驶者的运动，Speed 收尾使用角色当前步速。 */
export const MOVEMENT = {
  bobby: { cellMs: PLAYER.normalMs },
  speed: {
    ...continuous(PLAYER.fastMs),
    continuationCells: 3,
  },
  flight: continuous(ORIGINAL.fastMs),
  shovel: { durationMs: 32 * 31 },
  windmill: { rangeCells: 3 },
  cloud: continuous(ORIGINAL.normalMs),
  leaf: {
    normal: continuous(ORIGINAL.normalMs),
    waterfall: continuous(ORIGINAL.fastMs),
  },
  fireball: fireball(ORIGINAL.fastMs),
  bean: { segmentMs: ORIGINAL.normalMs },
} as const;

export function resolveActionMovementCadenceMs(
  action: RuntimeActionInstance,
  movement: ActionMovementCadence,
  stepMs: number,
): number {
  return movement.quantizeActionMotion
    ? quantizedActionCadenceMs(action, movement.cellMs, stepMs)
    : movement.cellMs;
}
