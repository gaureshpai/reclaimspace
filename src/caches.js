import { exec } from "node:child_process";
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

/** Clears the download cache of every installed package manager, or only measures it when `dry`. */
export async function cleanCaches({ dry = false, onResult = () => {} } = {}) {
  let freed = 0;
  for (const { name, find, clean, folder = "" } of TOOLS) {
    const found = await runAtHome(find).catch(() => "");
    if (!path.isAbsolute(found)) continue; // not installed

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

/**
 * Package managers read settings from the folder they start in. Starting in the home folder keeps
 * the project that is being cleaned from having a say.
 */
function runAtHome(command) {
  return new Promise((resolve, reject) => {
    const child = exec(command, { cwd: os.homedir(), env: trustedEnv() }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    });
    child.stdin.end(); // never wait for an answer
  });
}
