import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { remove, scan } from "../src/main.js";
import { sandbox } from "./helpers.js";

const noGit = spawnSync("git", ["--version"]).status !== 0;

/** Scans a sandbox and returns the folders found, relative to it. */
async function found(box, options) {
  const { targets } = await scan([box.dir], options);
  return targets.map((target) => path.relative(box.dir, target.path).replaceAll("\\", "/")).sort();
}

test("offers folders that a file shows can be rebuilt", async () => {
  const box = sandbox({
    "web/package.json": "{}",
    "web/node_modules/a/i.js": "",
    "web/.next/i": "",
    "web/dist/i": "",
    "rust/Cargo.toml": "",
    "rust/target/i": "",
    "php/composer.json": "",
    "php/vendor/i": "",
    "py/env/pyvenv.cfg": "",
    "py/__pycache__/a.pyc": "",
  });
  assert.deepEqual(await found(box), [
    "php/vendor",
    "py/__pycache__",
    "py/env",
    "rust/target",
    "web/.next",
    "web/dist",
    "web/node_modules",
  ]);
});

test("a name alone is not enough", async () => {
  const box = sandbox({
    "photos/out/1.jpg": "",
    "notes/vendor/contacts.txt": "",
    "config/env/prod.txt": "",
    "orphan/node_modules/i": "",
    "aim/target/i": "",
  });
  assert.deepEqual(await found(box), []);
});

test("logins and machine state are not junk", async () => {
  const box = sandbox({
    "package.json": "{}",
    ".wwebjs_auth/session": "",
    ".vagrant/machines/id": "",
    ".terraform/environment": "staging",
  });
  assert.deepEqual(await found(box), []);
});

test("leaves installed software alone", async () => {
  const box = sandbox({
    ".config/yarn/global/package.json": "{}",
    ".config/yarn/global/node_modules/i": "",
    "VSCode/resources/app/package.json": "{}",
    "VSCode/resources/app/node_modules/i": "",
    "Chat.app/Contents/Resources/package.json": "{}",
    "Chat.app/Contents/Resources/node_modules/i": "",
    "go/pkg/mod/lib@v1.2.3/go.mod": "",
    "go/pkg/mod/lib@v1.2.3/vendor/i": "",
    "lib/site-packages/jupyter/package.json": "{}",
    "lib/site-packages/jupyter/dist/i": "",
  });
  assert.deepEqual(await found(box), []);
});

test("ordinary folder names are searched", async () => {
  const box = sandbox();
  for (const name of ["app", "src", "lib", "library", "todo.app"]) {
    box.write({ [`${name}/package.json`]: "{}", [`${name}/node_modules/i`]: "" });
  }
  assert.equal((await found(box)).length, 5);
});

test("in git, offers only what git ignores", { skip: noGit }, async () => {
  const box = sandbox({
    ".gitignore": "node_modules\ndist\n",
    "a/package.json": "{}",
    "a/node_modules/i": "",
    "a/dist/i": "",
    "b/package.json": "{}",
    "b/build/release.sh": "committed",
    "c/package.json": "{}",
    "c/dist/forced.js": "committed although ignored",
    "d/package.json": "{}",
    "d/node_modules/i": "",
  });
  box.git("init", "-q");
  box.git("add", ".");
  box.git("add", "-f", "c/dist", "d/node_modules");
  box.git("commit", "-qm", "x");
  box.git("branch", "build/feature");
  box.write({ "e/package.json": "{}", "e/build/new.sh": "not committed yet" });

  const { kept } = await scan([box.dir]);
  assert.deepEqual(await found(box), ["a/dist", "a/node_modules"]);
  assert.deepEqual(
    kept.map((folder) => path.relative(box.dir, folder).replaceAll("\\", "/")),
    ["b/build", "c/dist", "d/node_modules", "e/build"],
  );
});

test("an un-ignored node_modules is still offered", { skip: noGit }, async () => {
  const box = sandbox({ "package.json": "{}", "node_modules/i": "" });
  box.git("init", "-q");
  assert.deepEqual(await found(box), ["node_modules"]);
});

test("does not follow symlinks", { skip: process.platform === "win32" }, async () => {
  const box = sandbox();
  box.write({ "package.json": "{}", "node_modules/i": "" }, box.home);
  fs.symlinkSync(box.home, path.join(box.dir, "link"));
  assert.deepEqual(await found(box), []);
});

test("overlapping folders are searched once", async () => {
  const box = sandbox({ "a/package.json": "{}", "a/node_modules/i": "" });
  const { targets } = await scan([box.dir, path.join(box.dir, "a")]);
  assert.equal(targets.length, 1);
});

test("refuses the disk root, node_modules, .git, files and missing folders", async () => {
  const box = sandbox({ "node_modules/a/i": "", ".git/HEAD": "", file: "" });
  await assert.rejects(scan([path.parse(box.dir).root]), /whole disk/);
  await assert.rejects(scan([path.join(box.dir, "node_modules", "a")]), /inside/);
  await assert.rejects(scan([path.join(box.dir, ".git")]), /inside/);
  await assert.rejects(scan([path.join(box.dir, "file")]), /not a folder/);
  await assert.rejects(scan([path.join(box.dir, "nope")]), /no such folder/);
});

test("sizes leave out hard-linked files, and rows are largest first", async () => {
  const box = sandbox({
    "a/package.json": "{}",
    "a/node_modules/own": "x".repeat(10),
    "b/package.json": "{}",
    "b/node_modules/own": "x".repeat(500),
    store: "x".repeat(9000),
  });
  fs.linkSync(path.join(box.dir, "store"), path.join(box.dir, "a/node_modules/linked"));
  const { targets } = await scan([box.dir]);
  assert.deepEqual(
    targets.map((target) => target.size),
    [500, 10],
  );
});

test("remove deletes the folder, but not through a symlink that replaced it", async () => {
  const box = sandbox({ "a/package.json": "{}", "a/node_modules/i": "" });
  box.write({ "node_modules/precious": "" }, box.home);
  const { targets } = await scan([box.dir]);
  if (process.platform !== "win32") {
    fs.renameSync(path.join(box.dir, "a"), path.join(box.dir, "moved"));
    fs.symlinkSync(box.home, path.join(box.dir, "a"));
    await assert.rejects(remove(targets[0]), /moved/);
    assert.ok(box.has("node_modules/precious", box.home));
    fs.unlinkSync(path.join(box.dir, "a"));
    fs.renameSync(path.join(box.dir, "moved"), path.join(box.dir, "a"));
  }
  await remove(targets[0]);
  assert.ok(!box.has("a/node_modules"));
  assert.ok(box.has("a/package.json"));
});
