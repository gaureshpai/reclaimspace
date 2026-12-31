import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BIN = fileURLToPath(new URL("../bin/reclaimspace.js", import.meta.url));

/** A throwaway folder with its own home folder in it, removed when the tests end. */
export function sandbox(files = {}) {
  const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "reclaimspace-")));
  process.on("exit", () => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  const dir = path.join(base, "work");
  fs.mkdirSync(home);
  fs.mkdirSync(dir);
  const outside = Object.entries(process.env).filter(([name]) => !/^git_/i.test(name));
  const env = {
    ...Object.fromEntries(outside),
    HOME: home,
    USERPROFILE: home,
    APPDATA: path.join(home, "AppData"),
    XDG_CONFIG_HOME: path.join(home, ".config"),
  };

  const box = {
    dir,
    home,
    env,
    /** Writes files; every parent folder is created. */
    write(more, root = dir) {
      for (const [name, content] of Object.entries(more)) {
        const file = path.join(root, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
      }
    },
    has: (name, root = dir) => fs.existsSync(path.join(root, name)),
    git: (...args) =>
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        cwd: dir,
        env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }),
    /** Runs the real command line tool, with no terminal attached. */
    run(args, { cwd = dir, input = "" } = {}) {
      const options = { cwd, env, input, encoding: "utf8", timeout: 20_000 };
      return spawnSync(process.execPath, [BIN, ...args], options);
    },
  };
  box.write(files);
  return box;
}
