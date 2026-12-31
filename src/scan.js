import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate as breathe } from "node:timers/promises";
import { matches, RC_FILE, readPatterns } from "./ignore.js";
import { RULES, SKIP } from "./rules.js";

/**
 * Finds folders that can be deleted and rebuilt. Symlinks are never followed.
 *
 * Files are read synchronously on purpose: it is about ten times faster than one promise per file,
 * and memory stays flat however large the tree is.
 *
 * @param {string[]} dirs Folders to search.
 * @param {object} [options]
 * @param {string[]} [options.ignore] Patterns to leave alone.
 * @param {string[]} [options.include] Offer exactly these names instead of the built-in rules.
 * @param {(searched: number) => void} [options.onProgress] Called now and then during the search.
 * @returns {Promise<{
 *   targets: {path: string, size: number, modified: Date, reason: string}[],
 *   kept: string[],
 *   unreadable: string[],
 * }>} `kept` holds folders with a known name that git would miss.
 */
export async function scan(dirs, { ignore = [], include = [], onProgress = () => {} } = {}) {
  const home = realHome();
  const found = new Map();
  const kept = new Set();
  const unreadable = new Set();
  const searched = new Set();
  const queue = dirs.map(checkRoot).map((dir) => {
    const above = lookAbove(dir);
    return { dir, inGit: above.inGit, patterns: [...ignore, ...above.patterns] };
  });

  while (queue.length > 0) {
    const projects = [];
    while (queue.length > 0) {
      const { dir, inGit, patterns } = queue.pop();
      if (searched.has(dir)) continue;
      searched.add(dir);
      if (searched.size % 200 === 0) {
        onProgress(searched.size);
        await breathe(); // lets Ctrl+C through
      }
      try {
        searchFolder(dir, inGit, patterns, projects);
      } catch {
        unreadable.add(dir);
      }
    }
    await askGit(projects);
  }

  function searchFolder(dir, parentInGit, parentPatterns, projects) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const names = new Set(entries.map((entry) => entry.name));
    const inGit = parentInGit || names.has(".git");
    const patterns = names.has(RC_FILE)
      ? [...parentPatterns, ...readPatterns(path.join(dir, RC_FILE))]
      : parentPatterns;

    const candidates = [];
    for (const entry of entries) {
      const { name } = entry;
      const folder = path.join(dir, name);
      if (!entry.isDirectory() || name === ".git" || matches(folder, patterns)) continue;

      const next = { dir: folder, inGit, patterns };
      if (include.length > 0) {
        if (matches(folder, include)) {
          found.set(folder, "--include");
          continue;
        }
      } else if (dir !== home) {
        const rule = RULES.find((candidate) => candidate.names.includes(name));
        const reason = rule && proof(rule, folder, names);
        if (reason) {
          candidates.push({ name, folder, reason, next, ambiguous: rule.ambiguous });
          continue;
        }
      }
      searchLater(next);
    }
    if (candidates.length > 0) projects.push({ dir, inGit, candidates });
  }

  function searchLater(next) {
    if (!matches(next.dir, SKIP)) queue.push(next);
  }

  async function askGit(projects) {
    while (projects.length > 0) {
      const batch = projects.splice(-8);
      await Promise.all(
        batch.map(async ({ dir, inGit, candidates }) => {
          const missed = inGit ? await gitWouldMiss(dir, candidates) : new Set();
          for (const { name, folder, reason, next } of candidates) {
            if (!missed.has(name)) {
              found.set(folder, reason);
              continue;
            }
            kept.add(folder);
            searchLater(next);
          }
        }),
      );
    }
  }

  const targets = [];
  for (const [folder, reason] of found) {
    const stats = fs.lstatSync(folder, { throwIfNoEntry: false });
    if (!stats) continue; // gone by now
    targets.push({ path: folder, size: freeableSize(folder), modified: stats.mtime, reason });
    onProgress(searched.size);
    await breathe();
  }
  targets.sort((a, b) => b.size - a.size);
  return { targets, kept: [...kept].sort(), unreadable: [...unreadable].sort() };
}

/** Deletes one scan result, unless a symlink took its place or a parent's place since the scan. */
export async function remove(target) {
  if (fs.realpathSync.native(target.path) !== target.path)
    throw new Error("it moved after the scan");
  await fs.promises.rm(target.path, { recursive: true, maxRetries: 3, retryDelay: 500 });
}

/** Bytes that deleting a folder gives back. Hard-linked files (pnpm, bun) free nothing by themselves. */
export function freeableSize(folder) {
  let size = 0;
  try {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        size += freeableSize(full);
      } else {
        const stats = fs.lstatSync(full);
        if (stats.nlink === 1) size += stats.size;
      }
    }
  } catch {
    // Unreadable, or deleted meanwhile: count what was seen.
  }
  return size;
}

function realHome() {
  try {
    return fs.realpathSync.native(os.homedir());
  } catch {
    return os.homedir();
  }
}

function checkRoot(dir) {
  let root;
  try {
    root = fs.realpathSync.native(dir);
  } catch (error) {
    throw new Error(
      `Cannot search ${dir}: ${error.code === "ENOENT" ? "no such folder" : error.message}`,
    );
  }
  if (!fs.statSync(root).isDirectory()) throw new Error(`Cannot search ${dir}: not a folder`);
  if (root === path.parse(root).root) {
    throw new Error(
      `Refusing to search the whole disk (${root}). Name a folder that holds your projects.`,
    );
  }
  if (root.split(path.sep).some((name) => name === "node_modules" || name === ".git")) {
    throw new Error(`Refusing to search inside ${root}: deleting parts of it would break it.`);
  }
  return root;
}

/** Config files and a git folder above a root count too, so `cd web` first is as safe as not. */
function lookAbove(root) {
  const patterns = [];
  let inGit = false;
  for (let dir = path.dirname(root); ; dir = path.dirname(dir)) {
    patterns.push(...readPatterns(path.join(dir, RC_FILE)));
    inGit ||= fs.existsSync(path.join(dir, ".git"));
    if (dir === path.dirname(dir)) return { patterns, inGit };
  }
}

/** Names the file that shows a folder can be rebuilt, if there is one. */
function proof({ beside, inside }, folder, siblings) {
  if (beside) return beside.find((file) => siblings.has(file));
  if (inside) return inside.find((file) => fs.existsSync(path.join(folder, file)));
  return "tool cache";
}

/** The candidates that hold files git tracks or, for ambiguous names, files git does not ignore. */
function gitWouldMiss(dir, candidates) {
  const list = ["ls-files", "-t", "--cached", "--others", "--exclude-standard", "--directory"];
  const names = candidates.map(({ name }) => name);
  const args = [
    "-c",
    "core.fsmonitor=false",
    "-C",
    dir,
    ...list,
    "--no-empty-directory",
    "--",
    ...names,
  ];
  // Started from the home folder: Windows would otherwise prefer a git.exe that sits in the project.
  const env = { ...process.env, GIT_DIR: undefined, GIT_WORK_TREE: undefined };
  const options = { cwd: os.homedir(), env, maxBuffer: Number.POSITIVE_INFINITY };
  return new Promise((resolve) => {
    execFile("git", args, options, (error, stdout) => {
      const missed = candidates.filter(({ name, ambiguous }) => {
        if (error) return ambiguous; // git could not say, so only sure names are offered
        const lines = stdout.split("\n").filter((line) => line.slice(2).startsWith(`${name}/`));
        return lines.some((line) => ambiguous || !line.startsWith("?"));
      });
      resolve(new Set(missed.map(({ name }) => name)));
    });
  });
}
