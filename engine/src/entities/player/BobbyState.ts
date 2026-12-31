import { MapEntityTypeId, type Direction, type JsonValue } from "@bobby/model";
import type { WorldQueryApi } from "../../world/behavior/WorldQueryApi.js";
import type { EntityFieldDefinition } from "../../world/entity/EntityDefinition.js";
import type {
  EntityId,
  EntityState,
} from "../../world/entity/EntityInstance.js";

/** Items carried by one Bobby inside the current gameplay World. */
export interface BobbyInventoryState {
  gas: boolean;
  kite: boolean;
  shovel: boolean;
  beans: number;
  lockKeys: number;
}

export type BobbySpeedPhase = "full" | "normal" | "slow";

/** Runtime-only locomotion state created by the original Speed mechanism. */
export interface BobbySpeedBoostState {
  direction: Direction;
  phase: BobbySpeedPhase;
}

/** 仅供 Runtime/default metadata 使用；稳定 Map ABI 不暴露 Bobby inventory 字段。 */
export const BOBBY_INVENTORY_FIELDS: readonly EntityFieldDefinition[] = [
  { key: "gas", kind: "boolean", label: "Gas", default: false },
  { key: "kite", kind: "boolean", label: "Kite", default: false },
  { key: "shovel", kind: "boolean", label: "Shovel", default: false },
  { key: "beans", kind: "number", label: "Beans", default: 0 },
  { key: "lockKeys", kind: "number", label: "Lock Keys", default: 0 },
];

export function readBobbyInventory(
  state: EntityState | undefined,
): BobbyInventoryState {
  return {
    gas: state?.gas === true,
    kite: state?.kite === true,
    shovel: state?.shovel === true,
    beans: nonNegativeInt(state?.beans),
    lockKeys: nonNegativeInt(state?.lockKeys),
  };
}

export function patchBobbyInventory(
  state: EntityState | undefined,
  patch: Partial<BobbyInventoryState>,
): EntityState {
  const current = readBobbyInventory(state);
  return {
    ...(state ?? {}),
    gas: patch.gas ?? current.gas,
    kite: patch.kite ?? current.kite,
    shovel: patch.shovel ?? current.shovel,
    beans: Math.max(0, Math.floor(patch.beans ?? current.beans)),
    lockKeys: Math.max(0, Math.floor(patch.lockKeys ?? current.lockKeys)),
  };
}

export function readBobbyLocomotionMoveMs(
  state: EntityState | undefined,
): number | null {
  const value = state?.locomotionMoveMs;
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

export function patchBobbyLocomotionMoveMs(
  state: EntityState | undefined,
  moveDurationMs: number,
): EntityState {
  return {
    ...(state ?? {}),
    locomotionMoveMs: moveDurationMs,
  };
}

export function readBobbySpeedBoost(
  state: EntityState | undefined,
): BobbySpeedBoostState | null {
  const raw = state?.speedBoost;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const direction = raw.direction;
  const phase = raw.phase;
  if (!isDirection(direction) || !isSpeedPhase(phase)) return null;
  return { direction, phase };
}

export function patchBobbySpeedBoost(
  state: EntityState | undefined,
  boost: BobbySpeedBoostState | null,
): EntityState {
  const result: EntityState = { ...(state ?? {}) };
  if (boost) result.speedBoost = { ...boost };
  else delete result.speedBoost;
  return result;
}

/**
 * mountId 记录 Bobby 与 Mower 等具体载具的驾驶关系；移动平台通过移动伴随者携带 Bobby。
 */
export function bobbyMountId(state: EntityState | undefined): EntityId | null {
  const value = state?.mountId;
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : null;
}

export function drivenMower(state: EntityState | undefined, query: Pick<WorldQueryApi, "entity">) {
  const id = bobbyMountId(state);
  const vehicle = id === null ? undefined : query.entity(id);
  return vehicle?.type === MapEntityTypeId.MOWER ? vehicle : undefined;
}

export function patchBobbyMount(
  state: EntityState | undefined,
  mountId: EntityId | null,
): EntityState {
  const result: EntityState = { ...(state ?? {}) };
  if (mountId === null) delete result.mountId;
  else result.mountId = mountId;
  return result;
}

export function isBobbyFlying(state: EntityState | undefined): boolean {
  return state?.flying === true;
}

export function patchBobbyFlight(
  state: EntityState | undefined,
  flying: boolean,
  transition: "takeoff" | "landing" | null = null,
): EntityState {
  const result: EntityState = { ...(state ?? {}), flying };
  // 离地后速度由飞行决定。起飞的后半格仍保留入格时的加速状态。
  if (flying) delete result.speedBoost;
  if (transition === null) delete result.flightTransition;
  else result.flightTransition = transition;
  return result;
}

function nonNegativeInt(value: JsonValue | undefined): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : 0;
}

function isDirection(value: JsonValue | undefined): value is Direction {
  return (
    value === "up" ||
    value === "down" ||
    value === "left" ||
    value === "right"
  );
}

function isSpeedPhase(value: JsonValue | undefined): value is BobbySpeedPhase {
  return value === "full" || value === "normal" || value === "slow";
}
