import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const browserEnvironment = { ...process.env };
delete browserEnvironment.DISPLAY;
delete browserEnvironment.WAYLAND_DISPLAY;
delete browserEnvironment.XAUTHORITY;

export function findBrowser() {
  const configured = process.env.BROWSER_PATH;
  if (configured && fs.existsSync(configured)) return configured;
  for (const name of ["google-chrome", "chromium", "chromium-browser"]) {
    const result = spawnSync("which", [name], { encoding: "utf8" });
    if (result.status === 0) return result.stdout.trim();
  }
  const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  return process.platform === "darwin" && fs.existsSync(macChrome) ? macChrome : null;
}

export async function createBrowserContext(cdp) {
  const { browserContextId } = await cdp.send("Target.createBrowserContext");
  const contextCdp = {
    send(method, params = {}, sessionId) {
      const contextParams = method === "Target.createTarget"
        ? { ...params, browserContextId }
        : params;
      return cdp.send(method, contextParams, sessionId);
    },
    evaluate(sessionId, expression) {
      return cdp.evaluate(sessionId, expression);
    },
  };
  return {
    cdp: contextCdp,
    dispose() {
      return cdp.send("Target.disposeBrowserContext", { browserContextId });
    },
  };
}

export function startBrowserRuntime(browserPath) {
  const profile = createBrowserProfile();
  const child = spawn(
    browserPath,
    [
      "--headless=new",
      // 保留音频交互和解码测试，只静音独立的测试浏览器。
      "--mute-audio",
      // 部分直达路径验证英文错误文案，固定新配置的首选语言以隔离宿主机偏好。
      "--accept-lang=en-US,en",
      "--window-size=1280,900",
      "--disable-gpu",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-background-networking",
      `--user-data-dir=${profile}`,
      "--remote-debugging-pipe",
      "about:blank",
    ],
    {
      env: browserEnvironment,
      stdio: ["ignore", "pipe", "pipe", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += String(chunk)));
  child.stderr.on("data", (chunk) => (stderr += String(chunk)));
  const input = child.stdio[3];
  const output = child.stdio[4];
  if (!input || !output) {
    child.kill("SIGKILL");
    removeBrowserProfile(profile);
    throw new Error("Chromium CDP pipe failed to open");
  }
  const cdp = createCdpPipe(input, output, child);
  return {
    cdp,
    stdout: () => stdout,
    stderr: () => stderr,
    async close() {
      cdp.close();
      child.kill("SIGKILL");
      await waitForBrowserClose(child);
      removeBrowserProfile(profile);
    },
  };
}

function createBrowserProfile() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bc5r-browser-smoke-"));
}

function removeBrowserProfile(profile) {
  fs.rmSync(profile, { recursive: true, force: true });
}

function waitForBrowserClose(child) {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve();
  return new Promise((resolve) => child.once("close", resolve));
}
function createCdpPipe(input, output, child) {
  let nextId = 1;
  let buffer = "";
  let closed = false;
  const pending = new Map();
  const fail = (error) => {
    if (closed) return;
    closed = true;
    const failure = error instanceof Error ? error : new Error(String(error));
    for (const request of pending.values()) request.reject(failure);
    pending.clear();
  };
  child.once("error", fail);
  child.once("exit", (code, signal) => {
    fail(
      new Error(
        `Chromium exited before CDP completed (${signal ?? `code ${code ?? "unknown"}`})`,
      ),
    );
  });
  input.once("error", fail);
  output.once("error", fail);
  output.once("close", () => fail(new Error("Chromium CDP pipe closed")));
  output.on("data", (chunk) => {
    if (closed) return;
    buffer += chunk.toString();
    let boundary = buffer.indexOf("\0");
    while (boundary >= 0) {
      const packet = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 1);
      if (packet) {
        try {
          const message = JSON.parse(packet);
          const request = message.id ? pending.get(message.id) : undefined;
          if (request) {
            pending.delete(message.id);
            if (message.error) request.reject(new Error(message.error.message));
            else request.resolve(message.result ?? {});
          }
        } catch (error) {
          fail(error);
          return;
        }
      }
      boundary = buffer.indexOf("\0");
    }
  });
  return {
    send(method, params = {}, sessionId) {
      if (closed) return Promise.reject(new Error("Chromium CDP pipe is closed"));
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try {
          input.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
        } catch (error) {
          pending.delete(id);
          reject(error);
        }
      });
    },
    async evaluate(sessionId, expression) {
      const response = await this.send(
        "Runtime.evaluate",
        { expression, returnByValue: true },
        sessionId,
      );
      if (response.exceptionDetails)
        throw new Error(`Browser evaluation failed: ${expression}`);
      return response.result?.value;
    },
    close() {
      if (!closed) {
        input.end();
        fail(new Error("Chromium CDP pipe closed"));
      }
    },
  };
}
