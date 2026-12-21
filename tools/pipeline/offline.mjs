import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { contentType } from "../lib/static-server.mjs";
import { legacyRoutePaths } from "../../web/src/app/routeMigrations.js";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function runtimeFiles(dist) {
  const files = new Map([
    ["/", "index.html"],
    ["/en", "en/index.html"],
    ["/offline/shell.html", "offline/shell.html"],
    ["/404.html", "404.html"],
  ]);
  const add = (relative) => files.set(`/${relative}`, relative);
  for (const [directory, pattern] of [
    ["app", /\.(js|css|woff2)$/],
    ["assets/art", /\.png$/],
    ["assets/audio", /\.ogg$/],
    ["assets/replays", /\.json$/],
  ]) {
    for (const name of fs.readdirSync(path.join(dist, directory), { recursive: true })) {
      if (pattern.test(name)) add(`${directory}/${name.split(path.sep).join("/")}`);
    }
  }

  // dist/assets 也包含开发专用 collection。以正式 discovery 决定可游玩的地图。
  function index(file) {
    add(file);
    return JSON.parse(fs.readFileSync(path.join(dist, file), "utf8"));
  }
  add("assets/adventure/index.json");
  for (const { id } of index("assets/maps/index.json").collections) {
    const directory = `assets/maps/${id}`;
    for (const map of index(`${directory}/index.json`).maps)
      add(`${directory}/${map.id}.json`);
  }
  return [...files.keys()].sort().map((url) => {
    const file = path.join(dist, files.get(url));
    const bytes = fs.readFileSync(file);
    return { url, bytes: bytes.length, sha256: sha256(bytes), type: contentType(file) };
  });
}

export function generateOfflineArtifacts(dist, shell, routes) {
  const directory = path.join(dist, "offline");
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "shell.html"), shell);

  const files = runtimeFiles(dist);
  const content = {
    files,
    routes: routes.flatMap(({ canonicalPath }) => [
      canonicalPath,
      ...legacyRoutePaths(canonicalPath),
    ]).sort(),
    bytes: files.reduce((sum, file) => sum + file.bytes, 0),
  };
  // 构建时间仅供展示。内容相同的两次发布应当共享相同版本和清单。
  const version = sha256(JSON.stringify(content)).slice(0, 12);
  const manifest = JSON.stringify({ version, ...content });
  fs.writeFileSync(path.join(directory, "manifest.json"), manifest);
  fs.writeFileSync(path.join(directory, "version.json"), JSON.stringify({
    version,
    builtAt: new Date().toISOString(),
    manifestHash: sha256(manifest),
  }));
}
