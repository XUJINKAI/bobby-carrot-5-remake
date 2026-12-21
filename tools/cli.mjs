import { spawnSync } from "node:child_process";
import { root, tscCommand } from "./lib/fs.mjs";

const [group, action] = process.argv.slice(2);

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (group === "original") {
  run(process.execPath, ["tools/original/cli.mjs", ...process.argv.slice(3)]);
} else if (group === "schema") {
  if (action === "examples") {
    // Storage 示例通过 Adventure 的正式 parser 生成，避免手写镜像漂移。
    // 并行测试也在读取这些包，复用已就绪的编译产物。
    run(tscCommand(), ["-b", "model", "adventure"]);
    run(process.execPath, ["tools/schema/examples.mjs", ...process.argv.slice(4)]);
  } else throw new Error("用法：node tools/cli.mjs schema examples [entity-type]");
} else if (group === "assets") {
  // 资产模块在加载时就导入 Model；冷启动必须先生成其包入口。
  run(tscCommand(), ["-b", "model"]);
  const {
    prepareAssets,
    rebuildAssets,
    rebuildAssetsTransactionally,
  } = await import("./pipeline/assets.mjs");
  const selectedTaskIds = process.argv
    .filter((argument) => argument.startsWith("--task="))
    .map((argument) => argument.slice("--task=".length));
  const options = {
    includeDevCollections: process.argv.includes("--dev"),
    ...(selectedTaskIds.length > 0 ? { selectedTaskIds } : {}),
  };
  const markReplayPresence = process.argv.includes("--replay-presence");
  const transactional = process.argv.includes("--transactional");
  if (transactional && action !== "rebuild") {
    throw new Error("只有 assets rebuild 支持 --transactional");
  }
  if (action === "rebuild" && transactional) {
    const beforeCommit = markReplayPresence
      ? async ({ repositoryRoot }) => {
        const { markReplayFilesAsVerified } = await import(
          "./replay/mark-verified-maps.mjs"
        );
        markReplayFilesAsVerified({ repositoryRoot });
      }
      : undefined;
    await rebuildAssetsTransactionally({ ...options, beforeCommit });
  } else if (action === "rebuild") {
    rebuildAssets(options);
  } else if (action === "prepare") {
    prepareAssets(options);
    if (markReplayPresence) {
      const { markReplayFilesAsVerified } = await import(
        "./replay/mark-verified-maps.mjs"
      );
      markReplayFilesAsVerified();
    }
  } else throw new Error("用法：node tools/cli.mjs assets prepare|rebuild");
} else if (group === "dev") run(process.execPath, ["tools/pipeline/dev.mjs"]);
else if (group === "build") run(process.execPath, ["tools/pipeline/build.mjs"]);
else if (group === "preview") run(process.execPath, ["tools/pipeline/preview.mjs"]);
else if (group === "test")
  run(process.execPath, ["tests/run.mjs", ...process.argv.slice(3)]);
else if (group === "verify" && action === "browser")
  run(process.execPath, ["--test", "tests/smoke/browser/browser.test.mjs"]);
else if (group === "verify") run(process.execPath, ["tools/pipeline/verify.mjs"]);
else if (group === "clean") run(process.execPath, ["tools/pipeline/clean.mjs"]);
else throw new Error("用法：node tools/cli.mjs dev|assets|build|preview|schema|test|verify|clean");
