import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { runAtHome } from "../src/caches.js";
import { BIN, sandbox } from "./helpers.js";

const PROJECT = { "package.json": "{}", "node_modules/i": "x".repeat(2048) };

test("--version prints only the version and --help shows every option", () => {
  const box = sandbox();
  const { version } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url)));
  assert.equal(box.run(["--version"]).stdout, `${version}\n`);
  const help = box.run(["--help"]).stdout;
  for (const flag of ["--dry", "--yes", "--ignore", "--save", "--include", "--deep-clean"]) {
    assert.match(help, new RegExp(flag));
  }
});

test("--dry shows the folder, its size and its reason, and deletes nothing", () => {
  const box = sandbox(PROJECT);
  for (const args of [["--dry"], ["-d"], ["--dry-run"], ["--dry", "--yes"]]) {
    const { stdout, status } = box.run(args);
    assert.match(stdout, /2\.0 KB +\d{4}-\d\d-\d\d +package\.json +node_modules/);
    assert.match(stdout, /Nothing was deleted/);
    assert.equal(status, 0);
    assert.ok(box.has("node_modules"));
  }
});

test("--yes deletes and reports what was reclaimed", () => {
  const box = sandbox({ ...PROJECT, "src/index.js": "" });
  const { stdout, status } = box.run(["--yes"]);
  assert.match(stdout, /Reclaimed 2\.0 KB from 1 folder\./);
  assert.equal(status, 0);
  assert.ok(!box.has("node_modules"));
  assert.ok(box.has("src/index.js"));
});

test("without a terminal it never deletes, whatever is piped in", () => {
  const box = sandbox(PROJECT);
  const { stderr, status } = box.run([], { input: "\n1\ny\n" });
  assert.match(stderr, /--yes/);
  assert.equal(status, 1);
  assert.ok(box.has("node_modules"));
});

test("--ui asks even when --yes is given", () => {
  const box = sandbox(PROJECT);
  assert.equal(box.run(["--ui", "--yes"]).status, 1);
  assert.ok(box.has("node_modules"));
});

test("mistakes on the command line stop the run before anything is deleted", () => {
  const box = sandbox(PROJECT);
  const mistakes = [
    ["--yes", ".", "no-such-folder"],
    ["--yes=false"],
    ["--yes", "--unknown"],
    ["--ignore", "--yes"],
    ["--yes", "--ignore", ""],
    ["--yes", "--include", ""],
    ["--yes", "--include", "dist,,"],
    ["--yes", "--save"],
    ["--yes", ""],
  ];
  for (const args of mistakes) {
    const { stderr, status } = box.run(args);
    assert.match(stderr, /^Error: /, args.join(" "));
    assert.equal(status, 1, args.join(" "));
    assert.ok(box.has("node_modules"), args.join(" "));
  }
});

test("--ignore, --include and their short forms", () => {
  const box = sandbox({ ...PROJECT, ".next/i": "", "tmp-files/i": "" });
  box.run(["--yes", "--ignore", "node_modules, .next"]);
  box.run(["--yes", "-i", "node_modules", "-i", ".next"]);
  assert.ok(box.has("node_modules") && box.has(".next"));
  box.run(["--yes", "-i", "./node_modules", "-i", path.join(box.dir, ".next")]);
  assert.ok(box.has("node_modules") && box.has(".next"));
  box.run(["--yes", "-c", "tmp-*"]);
  assert.ok(!box.has("tmp-files") && box.has("node_modules"));
});

test("--save remembers patterns and still reads folders as folders", () => {
  const box = sandbox({ "a/package.json": "{}", "a/node_modules/i": "", ...PROJECT });
  box.run(["--ignore", "legacy", "--save", "a", "--yes"]);
  assert.ok(box.has("node_modules") && !box.has("a/node_modules"));
  box.write({ "legacy/package.json": "{}", "legacy/node_modules/i": "" });
  box.run(["--yes"]);
  assert.ok(box.has("legacy/node_modules") && !box.has("node_modules"));
});

test("--save adds to a config file that Windows PowerShell wrote", () => {
  const box = sandbox({ ...PROJECT, "legacy/package.json": "{}", "legacy/dist/i": "" });
  const { stdout } = box.run(["--ignore", "legacy", "--save", "--dry"]);
  const [, config] = stdout.match(/^Saved to (.+)$/m);
  fs.writeFileSync(config, Buffer.from("\ufefflegacy\r\n", "utf16le"));
  box.run(["--ignore", "node_modules", "--save", "--dry"]);
  box.run(["--yes"]);
  assert.ok(box.has("legacy/dist") && box.has("node_modules"));
});

test("a folder can have any name", () => {
  const box = sandbox({ "constructor/package.json": "{}", "constructor/dist/i": "" });
  assert.match(box.run(["constructor", "--dry"]).stdout, /constructor.dist/);
});

test(".reclaimspacerc counts wherever it is", () => {
  const files = { "web/package.json": "{}", "web/dist/i": "", "web/.next/i": "" };
  const box = sandbox({ ".reclaimspacerc": "# keep\r\nweb/dist\r\n", ...files });
  box.run(["--yes"], { cwd: path.join(box.dir, "web") }); // from above
  assert.ok(box.has("web/dist") && !box.has("web/.next"));
  box.write({ "sub/.reclaimspacerc": "keep/", "sub/keep/package.json": "{}" });
  box.write({ "sub/keep/node_modules/i": "" });
  box.run(["--yes", "sub"]); // from inside the named folder
  assert.ok(box.has("sub/keep/node_modules"));
  box.write({ "sub/.reclaimspacerc": Buffer.from("\ufeffkeep\r\n", "utf16le") }); // PowerShell 5
  box.run(["--yes", "sub"]);
  assert.ok(box.has("sub/keep/node_modules"));
});

test("the config file of the current folder says nothing about other folders", () => {
  const box = sandbox({ "a/.reclaimspacerc": "legacy", "b/legacy/package.json": "{}" });
  box.write({ "b/legacy/node_modules/i": "" });
  box.run(["--yes", "../b"], { cwd: path.join(box.dir, "a") });
  assert.ok(!box.has("b/legacy/node_modules"));
});

test("nothing directly in the home folder is offered", () => {
  const box = sandbox();
  box.write({ ...PROJECT, ".cache/i": "", "code/package.json": "{}" }, box.home);
  box.write({ "code/node_modules/i": "" }, box.home);
  box.run(["--yes"], { cwd: box.home });
  assert.ok(box.has(".cache", box.home) && box.has("node_modules", box.home));
  assert.ok(!box.has("code/node_modules", box.home));
});

test("piped output is plain, and folder names cannot send escape codes", () => {
  const evil = process.platform === "win32" ? "evil\u202etxt" : "evil\x1b[2K\x1b]0;owned\x07";
  const box = sandbox({ [`${evil}/package.json`]: "{}", [`${evil}/node_modules/i`]: "" });
  const { stdout } = box.run(["--dry"]);
  assert.match(stdout, /evil\uFFFD/);
  assert.doesNotMatch(stdout, /(?!\n)[\p{Cc}\p{Cf}]/u);
});

const notRoot = process.getuid?.() > 0;
test("a folder that cannot be deleted is reported and fails the run", { skip: !notRoot }, () => {
  const box = sandbox({ "a/package.json": "{}", "a/node_modules/i": "", ...PROJECT });
  fs.chmodSync(path.join(box.dir, "a/node_modules"), 0o555);
  const { stdout, stderr, status } = box.run(["--yes"]);
  fs.chmodSync(path.join(box.dir, "a/node_modules"), 0o755);
  assert.match(stderr, /Failed +0 B/);
  assert.match(stdout, /Reclaimed 2\.0 KB from 1 folder\./);
  assert.equal(status, 1);
});

test("a folder that cannot be read completely is kept and fails the run", {
  skip: !notRoot,
}, () => {
  const box = sandbox({ "package.json": "{}", "dist/lib/.git/HEAD": "", "dist/i": "" });
  fs.chmodSync(path.join(box.dir, "dist/lib"), 0);
  const { stderr, status } = box.run(["--yes"]);
  fs.chmodSync(path.join(box.dir, "dist/lib"), 0o755);
  assert.match(stderr, /could not be read: dist/);
  assert.equal(status, 1);
  assert.ok(box.has("dist/i"));
});

const posix = process.platform !== "win32";
test("--deep-clean runs package managers from the home folder only", { skip: !posix }, () => {
  const box = sandbox(PROJECT);
  const tool = `#!/bin/sh
echo "$PWD $*" >> "$HOME/calls"
case "$*" in "cache dir") echo "$HOME/pip" ;; "cache purge") /bin/rm "$HOME/pip/wheel" ;; *) exit 1 ;; esac`;
  box.write({ "bin/pip": tool, "disk2/wheel": "x".repeat(4096) }, box.home);
  fs.symlinkSync(path.join(box.home, "disk2"), path.join(box.home, "pip"));
  box.write({ "bin/npm": "#!/bin/sh\necho broken >&2; exit 1" }, box.home);
  for (const name of fs.readdirSync(path.join(box.home, "bin"))) {
    fs.chmodSync(path.join(box.home, "bin", name), 0o755);
  }
  box.env.PATH = path.join(box.home, "bin"); // so pnpm and yarn are not installed

  const { stdout, status } = box.run(["-dc", "--dry"]);
  assert.match(
    stdout,
    /npm +cache +skipped: broken\npip +cache +4\.0 KB\n4\.0 KB can be reclaimed/,
  );
  assert.doesNotMatch(stdout, /pnpm|yarn/);
  assert.equal(status, 0);
  assert.ok(box.has("pip/wheel", box.home));
  assert.match(box.run(["--deep-clean"]).stdout, /4\.0 KB reclaimed from package manager caches/);
  assert.ok(!box.has("pip/wheel", box.home));
  assert.ok(box.has("node_modules"), "on its own it only clears caches");
  const calls = fs.readFileSync(path.join(box.home, "calls"), "utf8").trim().split("\n");
  assert.ok(calls.every((call) => call.startsWith(`${box.home} `)));
});

test("a program that gives no answer in time is stopped, with what it started", async () => {
  const box = sandbox();
  const beat = path.join(box.dir, "beat");
  box.write({
    "hang.cjs": `
      if (process.argv[2]) setInterval(() => require("fs").appendFileSync(process.argv[2], "."), 50);
      else require("child_process").spawn(process.execPath, [__filename, ${JSON.stringify(beat)}], { stdio: "inherit" });`,
  });
  const command = `"${process.execPath}" "${path.join(box.dir, "hang.cjs")}"`;
  await assert.rejects(runAtHome(command, 3000), /no answer in 3 seconds/);
  await setTimeout(1000);
  const beats = fs.statSync(beat).size;
  await setTimeout(500);
  assert.equal(fs.statSync(beat).size, beats);
});

/** Runs the tool in a real terminal and types keys, one every 0.3 s. Needs util-linux `script`. */
function type(box, keys, args = "") {
  const typed = keys.map((key) => `sleep 0.3; printf '${key}'`).join("; ");
  const command = `(sleep 0.7; ${typed}; sleep 0.5) | script -qec "'${process.execPath}' '${BIN}' ${args}" /dev/null`;
  return execFileSync("bash", ["-c", command], { cwd: box.dir, env: box.env, encoding: "utf8" });
}
const hasScript = process.platform === "linux" && spawnSync("script", ["--version"]).status === 0;

test("a signal from outside leaves the terminal usable", { skip: !hasScript }, () => {
  const box = sandbox(PROJECT);
  const start = `echo \\$\\$ > pid; exec '${process.execPath}' '${BIN}'`;
  const command = `(sleep 1; kill -INT $(cat pid); sleep 0.5) | script -qec "${start}" /dev/null`;
  const options = { cwd: box.dir, env: box.env, encoding: "utf8" };
  const { stdout } = spawnSync("bash", ["-c", command], options);
  assert.match(stdout, /Stopped\. Reclaimed 0 B/);
  assert.ok(stdout.endsWith("\x1b[?7h"));
});

test("the checklist: move, select, invert, quit", { skip: !hasScript }, () => {
  const box = sandbox();
  const reset = () => {
    for (const [name, size] of Object.entries({ a: 3000, b: 2000, c: 1000 })) {
      box.write({ [`${name}/package.json`]: "{}", [`${name}/dist/i`]: "x".repeat(size) });
    }
  };
  const left = () => ["a", "b", "c"].filter((name) => box.has(`${name}/dist`)).join("");

  reset();
  assert.match(type(box, ["\\r"]), /Nothing deleted/);
  assert.match(type(box, ["a", "q"]), /Nothing deleted/);
  assert.match(type(box, ["a", "\\003"]), /Nothing deleted/);
  assert.equal(left(), "abc");
  assert.doesNotMatch(
    type(box, ["q"], ". --deep-clean"),
    /cache/,
    "quitting also skips the caches",
  );
  const output = type(box, ["\\033[B", " ", "\\r"]);
  assert.match(output, /Enter delete 1 folder, 2\.0 KB/);
  assert.equal(left(), "ac");
  reset();
  type(box, [" ", "i", "\\r"]);
  assert.equal(left(), "a");
  reset();
  type(box, ["a", "\\r"]);
  assert.equal(left(), "");
});
