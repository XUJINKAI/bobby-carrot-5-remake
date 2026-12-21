import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { root } from "../../../tools/lib/fs.mjs";

const dist = path.join(root, "dist");
const read = (relative) => fs.readFileSync(path.join(dist, relative));
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function verifyOfflineBuild() {
  assert.ok(read("sw.js").length > 0);
  const version = JSON.parse(read("offline/version.json"));
  const raw = read("offline/manifest.json");
  assert.equal(hash(raw), version.manifestHash);
  const manifest = JSON.parse(raw);
  assert.equal(manifest.version, version.version);
  const { files, routes } = manifest;
  const urls = files.map((file) => file.url);
  assert.deepEqual(urls, [...new Set(urls)].sort());
  assert.equal(manifest.bytes, files.reduce((total, file) => total + file.bytes, 0));

  const published = fs.readdirSync(dist, { recursive: true })
    .map((name) => name.split(path.sep).join("/"));
  const paths = published.filter((file) => /(^|\/)index\.html$/.test(file))
    .map((name) => "/" + name.replace(/\/?index\.html$/, ""));
  assert.deepEqual(routes, paths.sort());
  const expected = new Set(["/", "/en", "/404.html", "/offline/shell.html"]);
  const { collections } = JSON.parse(read("assets/maps/index.json"));
  for (const name of published) {
    if (
      /^app\//.test(name) && !name.endsWith(".map") ||
      /^assets\/(art|audio|adventure|replays)\/.+\.(png|ogg|json)$/.test(name) ||
      name === "assets/maps/index.json" ||
      collections.some(({ id }) => name.startsWith(`assets/maps/${id}/`) && name.endsWith(".json"))
    ) expected.add("/" + name);
  }
  assert.deepEqual(new Set(urls), expected);
  const html = new Map([["/", "index.html"], ["/en", "en/index.html"]]);
  assert.match(read("offline/shell.html").toString(), /<div id="app"><\/div>/);
  for (const file of files) {
    const bytes = read(html.get(file.url) ?? file.url.slice(1));
    assert.equal(bytes.length, file.bytes, file.url);
    assert.equal(hash(bytes), file.sha256, file.url);
    assert.notEqual(file.type, "application/octet-stream", file.url);
  }
}
