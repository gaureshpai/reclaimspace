import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { trustedEnv } from "../src/env.js";
import { remove, scan } from "../src/main.js";
import { sandbox } from "./helpers.js";

const noGit = spawnSync("git", ["--version"]).status !== 0;

/** Scans a sandbox and returns the folders found, relative to it. */
async function found(box, options) {
  const { targets } = await scan([box.dir], options);
  return names(
    box,
    targets.map((target) => target.path),
  );
}

const names = (box, folders) =>
  folders.map((folder) => path.relative(box.dir, folder).replaceAll("\\", "/")).sort();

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
  assert.deepEqual(names(box, kept), ["b/build", "c/dist", "d/node_modules", "e/build"]);
});

test("git's answer is read correctly for unusual names", { skip: noGit }, async () => {
  const files = { "package.json": "{}", ".gitignore": "dist\ntarget\n" };
  const box = sandbox({ ...files, "dist/größe\u00a0.js": "", "node_modules/ü.js": "" });
  box.git("init", "-q");
  box.git("add", ".");
  box.git("add", "-f", "dist", "node_modules");
  assert.deepEqual(await found(box), []);
});

test("when git cannot answer, nothing in the repository is offered", { skip: noGit }, async () => {
  const box = sandbox({ "package.json": "{}", "node_modules/i": "", "dist/i": "" });
  box.git("init", "-q");
  box.write({ ".git/config": "not a config" });
  const { targets, kept } = await scan([box.dir]);
  assert.equal(targets.length, 0);
  assert.deepEqual(names(box, kept), ["dist", "node_modules"]);
});

test("a scanned repository cannot start programs", { skip: noGit }, async () => {
  const box = sandbox({ "package.json": "{}", "node_modules/i": "", "src/i": "1", "docs/i": "2" });
  box.git("init", "-q");
  box.git("add", "src", "docs", "package.json");
  box.git("commit", "-qm", "x");
  const tree = box.git("rev-parse", "HEAD:docs").trim();
  box.git("sparse-checkout", "init", "--cone", "--sparse-index");
  box.git("sparse-checkout", "set", "src");
  fs.rmSync(path.join(box.dir, ".git/objects", tree.slice(0, 2), tree.slice(2)), { force: true });
  const marker = path.join(box.home, "started").replaceAll("\\", "/");
  const settings = {
    "core.fsmonitor": `echo 1 > '${marker}'; false`,
    "core.repositoryformatversion": "1",
    "extensions.partialClone": "origin",
    "remote.origin.promisor": "true",
    "remote.origin.url": box.dir,
    "remote.origin.uploadpack": `echo 1 > '${marker}'; false`,
  };
  for (const [name, value] of Object.entries(settings)) box.git("config", name, value);
  await scan([box.dir]);
  assert.ok(!fs.existsSync(marker));
});

test("programs from the project are not on the PATH, nor are its npm settings", () => {
  const abs = (...parts) => path.resolve(path.sep, ...parts);
  const dirs = [abs("code", "node_modules", ".bin"), "bin", "", abs("usr", "bin")];
  const env = trustedEnv(
    { EXTRA: "1" },
    { Path: dirs.join(path.delimiter), npm_config_cache: "/victim", GIT_DIR: "/x", LANG: "C" },
  );
  assert.deepEqual(env, { Path: abs("usr", "bin"), LANG: "C", EXTRA: "1" });
});

test("a folder that holds a git repository is kept", async () => {
  const box = sandbox({ "package.json": "{}", "dist/.git": "gitdir: x", "dist/i": "" });
  box.write({ "composer.json": "{}", "vendor/org/lib/.git/HEAD": "" });
  const { targets, kept } = await scan([box.dir]);
  assert.equal(targets.length, 0);
  assert.deepEqual(names(box, kept), ["dist", "vendor"]);
});

test("a folder with something to ignore inside it is kept whole", async () => {
  const box = sandbox();
  for (const name of ["a", "b", "c"]) {
    box.write({ [`${name}/package.json`]: "{}", [`${name}/dist/keep/i`]: "" });
  }
  box.write({ "b/dist/keep/.reclaimspacerc": "i" });
  assert.deepEqual(await found(box, { ignore: ["a/dist/keep", "c/dist/gone"] }), ["c/dist"]);
  const include = ["dist"];
  assert.deepEqual(await found(box, { ignore: ["a/dist/keep"], include }), ["c/dist"]);
});

test("a config file can protect the folder it is in, wherever the search starts", async () => {
  const box = sandbox({ "legacy/.reclaimspacerc": ".", "legacy/package.json": "{}" });
  box.write({ "legacy/node_modules/i": "" });
  assert.deepEqual(await found(box), []);
  await assert.rejects(scan([path.join(box.dir, "legacy")]), /ignore pattern/);
});

test("a virtual environment with a project inside it is not offered", async () => {
  const box = sandbox({
    "a/env/pyvenv.cfg": "",
    "a/env/lib/i": "",
    "b/env/pyvenv.cfg": "",
    "b/env/mysite/manage.py": "",
  });
  assert.deepEqual(await found(box), ["a/env"]);
});

test("starting inside an ignored folder is refused", async () => {
  const box = sandbox({ ".reclaimspacerc": "legacy", "legacy/app/package.json": "{}" });
  await assert.rejects(scan([path.join(box.dir, "legacy/app")]), /ignore pattern "legacy"/);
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

test("does not follow a symlink that takes a folder's place during the scan", async () => {
  const box = sandbox();
  box.write({ "package.json": "{}", "dist/i": "" }, box.home);
  const dirs = Array.from({ length: 250 }, (_, i) => path.join(box.dir, `d${i}`));
  for (const dir of dirs) fs.mkdirSync(dir);
  const onProgress = () => {
    for (const dir of dirs.splice(0)) {
      fs.rmdirSync(dir);
      fs.symlinkSync(box.home, dir, "junction");
    }
  };
  assert.deepEqual(await found(box, { onProgress }), []);
  assert.equal(dirs.length, 0);
});

test("a folder that is replaced during the scan is not offered", async () => {
  const files = { "a/package.json": "{}", "a/dist/i": "", "b/package.json": "{}", "b/dist/i": "" };
  const box = sandbox(files);
  const onProgress = () => {
    for (const name of ["a", "b"]) {
      if (box.has(`${name}/old`)) return;
      fs.renameSync(path.join(box.dir, name, "dist"), path.join(box.dir, name, "old"));
      box.write({ [`${name}/dist/new`]: "" });
    }
  };
  const { targets } = await scan([box.dir], { onProgress });
  assert.equal(targets.length, 1); // the one that was finished before
  await assert.rejects(remove(targets[0]), /replaced/);
});

test("overlapping folders are searched once", async () => {
  const box = sandbox({ "a/package.json": "{}", "a/dist/sub/package.json": "{}" });
  box.write({ "a/dist/sub/node_modules/i": "" });
  const { targets } = await scan([box.dir, path.join(box.dir, "a"), path.join(box.dir, "a/dist")]);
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

test("sizes leave out files that have links elsewhere, and rows are largest first", async () => {
  const box = sandbox({
    "a/package.json": "{}",
    "a/node_modules/own": "x".repeat(10),
    "b/package.json": "{}",
    "b/node_modules/own": "x".repeat(500),
    store: "x".repeat(9000),
    "c/Cargo.toml": "",
    "c/target/deps/app": "x".repeat(70),
  });
  fs.linkSync(path.join(box.dir, "c/target/deps/app"), path.join(box.dir, "c/target/app"));
  fs.linkSync(path.join(box.dir, "store"), path.join(box.dir, "a/node_modules/linked"));
  const { targets } = await scan([box.dir]);
  assert.deepEqual(
    targets.map((target) => target.size),
    [500, 70, 10],
  );
});

test("remove deletes the folder, but not what took its place", async () => {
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
  fs.renameSync(path.join(box.dir, "a/node_modules"), path.join(box.dir, "scanned"));
  box.write({ "a/node_modules/new": "" });
  await assert.rejects(remove(targets[0]), /replaced/);
  assert.ok(box.has("a/node_modules/new"));
  fs.rmSync(path.join(box.dir, "a/node_modules"), { recursive: true });
  fs.renameSync(path.join(box.dir, "scanned"), path.join(box.dir, "a/node_modules"));
  await remove(targets[0]);
  assert.ok(!box.has("a/node_modules"));
  assert.ok(box.has("a/package.json"));
});
