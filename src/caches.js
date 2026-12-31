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
    let found = "";
    try {
      found = await runAtHome(find, 30_000);
    } catch (error) {
      if (error.killed) onResult({ name, size: 0, error: new Error("no answer in 30 seconds") });
    }
    if (!path.isAbsolute(found)) continue; // not installed, or its cache is turned off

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
function runAtHome(command, timeout = 0) {
  return new Promise((resolve, reject) => {
    const options = { cwd: os.homedir(), env: trustedEnv(), timeout };
    // With "exec" the shell becomes the program, so that the time limit ends the program too.
    const line = process.platform === "win32" ? command : `exec ${command}`;
    const child = exec(line, options, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    });
    child.stdin.end(); // never wait for an answer
  });
}
