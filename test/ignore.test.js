import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { globalConfigFile, matches, namesInside } from "../src/ignore.js";

const at = (file) => file.split("/").join(path.sep);

test("patterns match the end of a path, at any depth", () => {
  const yes = [
    ["/code/web/dist", "dist"],
    ["/code/web/dist", "DIST"],
    ["/code/web/dist", "web/dist"],
    ["/code/web/dist", "/code/web/dist"],
    ["/code/web", "web/"],
    ["/code/web", "**/web/**"],
    ["/code/packages/b/x/dist", "packages/b/**"],
    ["/code/my-app", "my-*"],
    ["/code/app1", "app?"],
    ["/code/a.b", "a.b"],
  ];
  for (const [file, pattern] of yes) assert.ok(matches(at(file), [pattern]), `${pattern} ${file}`);

  const no = [
    ["/code/web/dist", "web"],
    ["/code/web/dist", "dis"],
    ["/code/web/dist", "code/dist"],
    ["/code/axb", "a.b"],
    ["/code/web", "/"],
  ];
  for (const [file, pattern] of no) assert.ok(!matches(at(file), [pattern]), `${pattern} ${file}`);
});

test("a pattern can name something inside a folder", () => {
  const inside = (...patterns) => namesInside(at("/code/web/dist"), patterns);
  const yes = ["dist/keep", "web/dist/a/b", "/code/web/dist/keep", "*/keep"];
  assert.deepEqual(inside(...yes, "keep", "web/dist", "src/keep", "**/keep", "web/**/keep"), yes);
});

test("no pattern can make matching hang", () => {
  const started = Date.now();
  matches(at(`/${"a".repeat(255)}`), [`${"*a".repeat(60)}*b`]);
  assert.ok(Date.now() - started < 1000);
});

test("the global config file follows each platform's convention", () => {
  const end = (...args) => globalConfigFile(...args).replaceAll("\\", "/");
  assert.match(end("linux", {}), /\/\.config\/reclaimspace\/\.reclaimspacerc$/);
  assert.match(end("linux", { XDG_CONFIG_HOME: "/x" }), /^\/x\/reclaimspace\/\.reclaimspacerc$/);
  assert.match(end("darwin", {}), /\/Library\/Application Support\/reclaimspace\//);
  assert.match(end("win32", { APPDATA: "/roaming" }), /^\/roaming\/reclaimspace\//);
});
