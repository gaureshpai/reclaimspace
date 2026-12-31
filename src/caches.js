import { exec, execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { trustedEnv } from "./env.js";
import { measure } from "./scan.js";

const TOOLS = [
  {
    name: "npm",
    find: "npm config get cache",
    clean: "npm cache clean --force",
    folder: "_cacache",
  },
  { name: "pnpm", find: "pnpm store path", clean: "pnpm store prune" },
  { name: "yarn", find: "yarn cache dir", clean: "yarn cache clean" },
  { name: "pip", find: "pip cache dir", clean: "pip cache purge" },
];

const windows = process.platform === "win32";

/**
 * Clears the download cache of every installed package manager, or only measures it when `dry`.
 * `onResult` gets `skipped`, a reason, for a package manager that does not tell where its cache is.
 */
export async function cleanCaches({ dry = false, onResult = () => {} } = {}) {
  let freed = 0;
  for (const { name, find, clean, folder = "" } of TOOLS) {
    if (!installed(name)) continue;
    let found;
    try {
      found = await runAtHome(find, 30_000);
      if (!path.isAbsolute(found)) throw new Error("it names no cache folder");
    } catch (error) {
      const [first, second] = error.message.split("\n"); // the first line only repeats the command
      onResult({ name, size: 0, skipped: second || first });
      continue;
    }

    const cache = path.join(found, folder);
    const before = measure(cache).size;
    try {
      if (!dry) await runAtHome(clean);
      const size = dry ? before : Math.max(0, before - measure(cache).size);
      freed += size;
      onResult({ name, size });
    } catch (error) {
      onResult({ name, size: 0, error });
    }
  }
  return freed;
}

function installed(name) {
  const [, folders = ""] = Object.entries(trustedEnv()).find(([key]) => /^path$/i.test(key)) ?? [];
  const files = windows ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name];
  return folders
    .split(path.delimiter)
    .some((dir) => files.some((file) => fs.existsSync(path.join(dir, file))));
}

/**
 * Package managers read settings from the folder they start in. Starting in the home folder keeps
 * the project that is being cleaned from having a say.
 */
export function runAtHome(command, timeout) {
  return new Promise((resolve, reject) => {
    const options = { cwd: os.homedir(), env: trustedEnv() };
    let timer;
    let late = false;
    // With "exec" the shell becomes the program, so that stopping it stops the program.
    const child = exec(windows ? command : `exec ${command}`, options, (error, stdout) => {
      clearTimeout(timer);
      if (late) reject(new Error(`no answer in ${timeout / 1000} seconds`));
      else if (error) reject(error);
      else resolve(stdout.trim());
    });
    child.stdin.end(); // never wait for an answer
    if (timeout) {
      timer = setTimeout(() => {
        late = true;
        if (windows) execFile("taskkill", ["/pid", String(child.pid), "/t", "/f"], options);
        else child.kill();
      }, timeout);
    }
  });
}
