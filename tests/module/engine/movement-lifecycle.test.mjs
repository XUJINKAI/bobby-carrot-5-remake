import test from "node:test";
import assert from "node:assert/strict";
import { RuntimeActionRegistry } from "../../../engine/dist/world/action/RuntimeActionRegistry.js";
import { BehaviorRegistry } from "../../../engine/dist/world/behavior/BehaviorRegistry.js";
import { EntityRegistry } from "../../../engine/dist/world/entity/EntityRegistry.js";
import { World } from "../../support/engine/World.mjs";
import { testFactRegistry } from "../../support/engine/testFactRegistry.mjs";

function runtime(onEnter, { onArrive, onTick, actions } = {}) {
  const entities = new EntityRegistry();
  entities.registerAll([
    { type: "floor", presenceFacts: ["walkable"] },
    { type: "player", presenceFacts: ["player"] },
    {
      type: "trigger",
      presenceFacts: ["trigger"],
      behaviors: ["trigger-enter"],
    },
  ]);
  const behaviors = new BehaviorRegistry();
  behaviors.register({ id: "trigger-enter", onEnter, onArrive, onTick });
  const world = new World(
    {
      schemaVersion: 1,
      width: 2,
      height: 1,
      entities: [
        { type: "floor", x: 0, y: 0 },
        { type: "floor", x: 1, y: 0 },
        { type: "player", x: 0, y: 0 },
        { type: "trigger", x: 1, y: 0 },
      ],
    },
    { entities, behaviors, actions, facts: testFactRegistry("trigger"), motionDurationMs: 100 },
  );
  return { world, actorId: world.query.entitiesWithFact("player")[0].id };
}

function moveRight(world, actorId) {
  return world.step({
    intents: [
      {
        type: "move",
        actorId,
        direction: "right",
        cause: { type: "player-input", source: "test" },
      },
    ],
  });
}

test("movement interaction marker 在任意 WorldTick 跨过中点时只执行一次", () => {
  const { world, actorId } = runtime(({ self, commands }) => {
    commands.setState(self.entity.id, {
      hits: Number(self.entity.state?.hits ?? 0) + 1,
    });
  });

  const started = moveRight(world, actorId);
  assert.equal(world.entity(actorId).anchor.x, 1);
  assert.equal(started.events.length, 0);
  assert.equal(world.query.entitiesWithFact("trigger")[0].state, undefined);

  const crossed = world.update({ tick: 0, stepMs: 60 });
  assert.equal(world.query.entitiesWithFact("trigger")[0].state.hits, 1);
  assert.deepEqual(
    crossed.deltas
      .filter((delta) => delta.type === "motion-marker")
      .map((delta) => delta.marker),
    ["departed", "interaction"],
  );

  world.update({ tick: 1, stepMs: 10 });
  assert.equal(world.query.entitiesWithFact("trigger")[0].state.hits, 1);
});

test("跨过中点和终点时，两批 Action 分别读取提交结果，按各自的剩余时间推进", () => {
  const trace = [];
  const actions = new RuntimeActionRegistry();
  const probe = (name) => ({ kind: "probe", state: { name } });
  actions.register({
    kind: "probe",
    onRepeat(state, next) {
      state.name = next.name;
    },
    update({ action, time, commands, query }) {
      const { name } = action.state;
      trace.push([name, time.tick, time.stepMs, query.global().moves]);
      if (name === "renewed") {
        commands.setGlobal("moves", 2);
        commands.startAction(probe("next"));
      }
      if (name === "midpoint") commands.setGlobal("moves", 3);
      return "complete";
    },
  });
  const { world, actorId } = runtime(
    ({ actor, commands }) => {
      commands.startAction({ ...probe("renewed"), ownerEntityId: actor.id });
      commands.startAction(probe("midpoint"));
    },
    {
      actions,
      onArrive({ commands }) {
        commands.startAction(probe("arrival"));
      },
      onTick({ query, time }) {
        trace.push(["tick", time.tick, time.stepMs, query.global().moves]);
      },
    },
  );

  moveRight(world, actorId);
  world.update({ tick: 0, stepMs: 30 });
  world.startAction({ ...probe("original"), ownerEntityId: actorId });
  world.update({ tick: 1, stepMs: 70 });
  world.update({ tick: 2, stepMs: 10 });
  assert.deepEqual(trace, [
    ["tick", 0, 30, 1],
    ["renewed", 1, 70, 1],
    ["midpoint", 1, 50, 2],
    ["arrival", 1, 0, 2],
    ["tick", 1, 70, 3],
    ["next", 2, 10, 3],
    ["tick", 2, 10, 3],
  ]);
});

test("先行动作可以在同一拍取消移动标记刚启动的动作", () => {
  const actions = new RuntimeActionRegistry();
  actions.register({
    kind: "pending",
    onRepeat() {},
    update() {
      assert.fail("已取消的动作仍被推进");
    },
  });
  actions.register({
    kind: "stop",
    update({ action, commands }) {
      commands.cancelAction({ kind: "pending", ownerEntityId: action.ownerEntityId });
      return "complete";
    },
  });
  const { world, actorId } = runtime(({ actor, commands }) => {
    commands.startAction({ kind: "pending", ownerEntityId: actor.id });
  }, { actions });
  moveRight(world, actorId);
  world.startAction({ kind: "stop", ownerEntityId: actorId });
  const { mutations } = world.update({ tick: 0, stepMs: 60 });
  assert.equal(mutations.actionsStarted.length, 1);
  assert.deepEqual(mutations.actionsCancelled, mutations.actionsStarted);
  assert.equal(world.actions.active.length, 0);
});

test("拍首动作和抵达时新建的动作同时移动同一角色时，一起裁决并分别回报", () => {
  const results = [];
  const actions = new RuntimeActionRegistry();
  actions.register({
    kind: "move",
    update({ action }) {
      return {
        status: "complete",
        intents: [{
          type: "move",
          actorId: action.ownerEntityId,
          direction: "left",
          cause: { type: "forced" },
        }],
      };
    },
    onIntentResult({ action, result }) {
      results.push([action.id, result.passage.reason]);
    },
  });
  const { world, actorId } = runtime(undefined, {
    actions,
    onArrive({ actor, commands }) {
      commands.startAction({ kind: "move", ownerEntityId: actor.id });
    },
  });
  moveRight(world, actorId);
  const existing = world.startAction({ kind: "move", ownerEntityId: actorId });
  const step = world.update({ tick: 0, stepMs: 100 });
  assert.deepEqual(results, [
    [existing, "participant-conflict"],
    [step.mutations.actionsStarted[0], "participant-conflict"],
  ]);
  assert.equal(world.entity(actorId).anchor.x, 1);
  assert.equal(world.actions.active.length, 0);
});

test("midpoint death 冻结 World pose 并保持 marker 到中断的因果顺序", () => {
  const { world, actorId } = runtime(({ actor, commands }) => {
    commands.downActor(actor.id, "trap");
  });

  moveRight(world, actorId);
  const result = world.update({ tick: 0, stepMs: 60 });
  const motion = world.movement.motions.forEntity(actorId);
  assert.equal(motion.status, "interrupted");
  assert.equal(motion.progress, 0.5);
  assert.deepEqual(world.movement.motions.poseFor(actorId, { x: 1, y: 0 }), {
    x: 0.5,
    y: 0,
  });

  const causalTypes = result.deltas.map((delta) => delta.type);
  assert.ok(
    causalTypes.indexOf("motion-marker") <
      causalTypes.indexOf("actor-lifecycle-changed"),
  );
  assert.ok(
    causalTypes.indexOf("world-event") <
      causalTypes.indexOf("motion-interrupted"),
  );
});

test("movement snapshot 保存已跨过的 marker", () => {
  const { world, actorId } = runtime(({ self, commands }) => {
    commands.setState(self.entity.id, {
      hits: Number(self.entity.state?.hits ?? 0) + 1,
    });
  });
  moveRight(world, actorId);
  world.update({ tick: 0, stepMs: 60 });
  const snapshot = world.snapshot();
  world.update({ tick: 1, stepMs: 40 });

  world.restore(snapshot);
  world.update({ tick: 1, stepMs: 40 });
  assert.equal(world.query.entitiesWithFact("trigger")[0].state.hits, 1);
});

test("World 失败后拒绝 revive 并保留死亡时冻结的 motion", () => {
  const { world, actorId } = runtime(({ actor, commands }) => {
    commands.downActor(actor.id, "trap");
  });
  moveRight(world, actorId);
  world.update({ tick: 0, stepMs: 60 });
  assert.equal(world.movement.motions.forEntity(actorId).status, "interrupted");
  assert.equal(world.dead, true);

  const revived = world.reviveActor(actorId);
  assert.equal(revived.events.length, 0);
  assert.equal(world.movement.motions.forEntity(actorId).status, "interrupted");
});

test("destroy 中断并清除实体正在进行的 motion", () => {
  const { world, actorId } = runtime(({ actor, commands }) => {
    commands.destroy(actor.id);
  });
  moveRight(world, actorId);
  const result = world.update({ tick: 0, stepMs: 60 });

  assert.equal(world.entity(actorId), undefined);
  assert.equal(world.movement.motions.forEntity(actorId), undefined);
  const types = result.deltas.map((delta) => delta.type);
  assert.ok(types.indexOf("motion-marker") < types.indexOf("motion-interrupted"));
  assert.ok(types.indexOf("motion-interrupted") < types.indexOf("motion-cleared"));
  assert.ok(types.indexOf("motion-cleared") < types.indexOf("entity-destroyed"));
});
