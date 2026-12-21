import assert from "node:assert/strict";
import { createBrowserContext } from "../../../support/browser/chromium.mjs";
import { startOfflineServer } from "../../../support/browser/offlineServer.mjs";
import { waitForBrowserState } from "./source/browser-regression-wait.mjs";
import { holdDirection } from "./source/keyboard-navigation-browser-checks.mjs";

export async function runOfflineSmoke(browser) {
  const context = await createBrowserContext(browser);
  const { cdp } = context;
  const site = await startOfflineServer();
  const { origin, state } = site;
  let session;
  let target;
  const send = (method, params) => cdp.send(method, params, session);
  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails)
      throw new Error(result.exceptionDetails.exception?.description ?? expression);
    return result.result.value;
  }
  async function wait(expression, timeout = 15000) {
    try {
      await waitForBrowserState(() => evaluate(expression), timeout);
    } catch (cause) {
      const text = await evaluate("location.href + ' ' + document.body?.innerText.slice(0, 650)");
      throw new Error(`离线回归等待失败 ${expression}：${text}`, { cause });
    }
  }
  const visible = (selector) => `Boolean(document.querySelector('${selector}'))`;
  async function click(action) {
    const selector = `[data-offline="${action}"]:enabled`;
    await wait(visible(selector));
    await evaluate(`document.querySelector('${selector}').click()`);
  }
  async function navigate(pathname, selector) {
    const result = await send("Page.navigate", { url: origin + pathname });
    assert.equal(result.errorText, undefined, pathname);
    await wait(visible(selector));
  }
  async function network(offline) {
    state.connected = !offline;
    await send("Network.emulateNetworkConditions", {
      offline,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
  }
  async function open() {
    target = (await cdp.send("Target.createTarget", { url: "about:blank" })).targetId;
    session = (await cdp.send("Target.attachToTarget", { targetId: target, flatten: true })).sessionId;
    await send("Page.enable");
    await send("Network.enable");
    await send("Network.setBlockedURLs", {
      urls: ["https://www.googletagmanager.com/*", "https://www.google-analytics.com/*"],
    });
  }

  const ready = '.offline-settings[data-ready="true"]';
  const offline = ready + '[data-mode="offline"]';
  const online = ready + '[data-mode="online"]';
  try {
    await open();
    await navigate("/", ".engine-screen-joystick-layer");
    await navigate("/adventure/play/1-1", ".original-adventure-game #game");
    assert.equal(await evaluate("navigator.serviceWorker.getRegistrations().then(r => r.length)"), 0);
    assert.deepEqual(state.requests.filter((url) =>
      /^\/(offline\/|sw\.js|app\/(checks|mountSettingsPage)-)/.test(url)), []);

    await navigate("/settings", online);
    await click("offline");
    await click("dismiss");
    assert.deepEqual(state.downloads, []);
    await click("download");
    await wait(visible('[data-offline="check"]'), 60000);
    assert.equal(state.downloads.length, new Set(site.manifest.files.map((file) => file.sha256)).size);
    assert.ok(await evaluate(visible(online)));
    state.downloads.length = 0;
    await navigate("/explore/play/original/1-2", ".game-page #game");
    assert.ok(state.requests.includes("/explore/play/original/1-2"));
    const other = { target, session };
    await open();
    await navigate("/settings", online);
    await click("offline");
    await click("confirm");
    await wait(visible(offline));
    await waitForBrowserState(() => cdp.evaluate(other.session,
      "performance.getEntriesByType('navigation')[0]?.type === 'reload' && Boolean(document.querySelector('#game'))"));
    await cdp.send("Target.closeTarget", { targetId: other.target });
    assert.deepEqual(state.downloads, []);
    await click("online");
    await click("confirm");
    await wait(visible(online));
    await click("offline");
    await click("confirm");
    await wait(visible(offline));
    assert.deepEqual(state.downloads, []);
    await send("ServiceWorker.enable");
    await send("ServiceWorker.stopAllWorkers");
    await cdp.send("Target.closeTarget", { targetId: target });
    state.requests.length = 0;
    await open();
    await network(true);
    await navigate("/", ".engine-screen-joystick-layer");
    await navigate("/en", "html[lang=en] .engine-screen-joystick-layer");
    assert.equal(await evaluate("document.documentElement.lang"), "en");
    await navigate("/explore/play/original/40-10?from=test#game", ".game-page #game");
    assert.equal(await evaluate("location.search + location.hash"), "?from=test#game");
    await wait("document.querySelector('.engine-gameplay-hud-steps')?.textContent === '0'");
    await wait("document.activeElement?.id === 'game'");
    // 进入关卡的动画期间输入可能被吞掉，等到 HUD 确认游戏已接受移动。
    await waitForBrowserState(async () => {
      await holdDirection(cdp, session, "ArrowRight", 39);
      return evaluate("Number(document.querySelector('.engine-gameplay-hud-steps')?.textContent) > 0");
    });
    await navigate("/adventure/play/1-1", ".original-adventure-game #game");
    await navigate("/explore/play/novoban-pushbox/01", ".game-page #game");
    assert.equal(await evaluate("location.pathname"), "/explore/play/novoban/01");
    assert.ok(await evaluate(`(async () => {
      const replay = await fetch("/assets/replays/original/1-1.json");
      const track = await fetch("/assets/audio/original/modern/title.ogg");
      const audio = new OfflineAudioContext(1, 1, 44100);
      const decoded = await audio.decodeAudioData(await track.arrayBuffer());
      return (await replay.json()).formatVersion === 1 && decoded.duration > 0;
    })()`));
    await navigate("/unknown-offline-page", 'meta[name="robots"]');
    assert.ok(await evaluate("document.title.includes('页面不存在')"));
    assert.equal(await evaluate("performance.getEntriesByType('navigation')[0].responseStatus"), 404);
    assert.deepEqual(state.requests.filter((url) => !url.startsWith("/sw.js")), []);
    await navigate("/settings", offline);
    await network(false);
    await click("check");
    await wait("document.querySelector('.feedback')?.textContent.includes('up to date')");
    assert.deepEqual(state.downloads, []);
    assert.equal(state.requests.filter((url) => url === "/offline/manifest.json").length, 0);
    const next = site.publish();
    await evaluate(`(() => {
      const now = Date.now();
      Date.now = () => now + 7 * 3600_000;
      window.dispatchEvent(new Event("online"));
    })()`);
    await wait(visible('[data-offline="update"]'));
    await click("later");
    assert.equal(await evaluate(visible('[data-offline="update"]')), false);
    await navigate("/en", ".home-update");
    await evaluate("document.querySelector('.home-update').click()");
    await wait(visible('[data-offline="update"]'));
    assert.deepEqual(state.downloads, []);
    const expected = state.overrides.get("/assets/new.json");
    state.overrides.set("/assets/new.json", "corrupt");
    await click("update");
    await click("confirm");
    await wait(visible('[data-offline="retry"]'));
    assert.equal(await evaluate("document.querySelector('.offline-settings dd').textContent"),
      site.manifest.version);
    assert.deepEqual(state.downloads, ["/assets/new.json"]);
    await network(true);
    await navigate("/explore/play/robo2/01", ".game-page #game");
    await navigate("/settings", offline);
    await network(false);
    state.downloads.length = 0;
    state.overrides.set("/assets/new.json", expected);
    await click("update");
    await click("confirm");
    await wait(`document.querySelector('.offline-settings dd')?.textContent === '${next.version}'`);
    assert.deepEqual(state.downloads, ["/assets/new.json"]);
    const hash = next.files.find((file) => file.url === "/assets/new.json").sha256;
    await evaluate(`caches.open("bc5r:offline:/").then(cache =>
      cache.put("/offline/content/${hash}", new Response("broken")))`);
    state.downloads.length = 0;
    await click("repair");
    await wait("document.querySelector('.feedback')?.textContent.includes('Verification complete')");
    assert.deepEqual(state.downloads, ["/assets/new.json"]);
    assert.deepEqual(await evaluate("fetch('/assets/new.json').then(r => r.json())"), { release: 2 });
    await evaluate("caches.open('separate-cache').then(() => true)");
    await evaluate("localStorage.setItem('bc5r:editor/autosave','offline-test')");
    const data = await evaluate("JSON.stringify({...localStorage})");
    await click("clear");
    await click("confirm");
    await wait(visible(online));
    assert.equal(await evaluate("localStorage.getItem('bc5r:editor/autosave')"), "offline-test");
    assert.deepEqual(JSON.parse(await evaluate("JSON.stringify({...localStorage})")), JSON.parse(data));
    assert.deepEqual(await evaluate("caches.keys()"), ["separate-cache"]);
    assert.ok(await evaluate(visible('[data-offline="download"]')));
  } finally {
    await context.dispose();
    await site.close();
  }
}
