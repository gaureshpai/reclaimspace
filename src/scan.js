import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate as breathe } from "node:timers/promises";
import { trustedEnv } from "./env.js";
import { matches, namesInside, RC_FILE, readPatterns, resolvePattern } from "./ignore.js";
import { RULES, SKIP } from "./rules.js";

/** Where home folders live. Tools keep state such as ~/.cache in them, so nothing directly there is offered. */
const HOMES = /^(\/home|\/Users|[a-z]:\\Users)$/i;

/** What a folder must not hold: commits that may exist nowhere else, or the user's own settings. */
const PRECIOUS = [".git", RC_FILE];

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
 *   targets: {path: string, size: number, modified: Date, reason: string, ino: number}[],
 *   kept: string[],
 *   unreadable: string[],
 * }>} `kept` holds known folders that may contain the user's own files.
 */
export async function scan(dirs, { ignore = [], include = [], onProgress = () => {} } = {}) {
  const found = new Map();
  const kept = new Set();
  const unreadable = new Set();
  const searched = new Set();
  const queue = dirs.map((dir) => startAt(dir, ignore));
  const home = resolvePattern(os.homedir());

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
    if (!look(dir)?.isDirectory()) return; // a symlink took its place since it was listed
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const names = new Set(entries.map((entry) => entry.name));
    const inGit = parentInGit || names.has(".git");
    const patterns = names.has(RC_FILE)
      ? [...parentPatterns, ...readPatterns(path.join(dir, RC_FILE))]
      : parentPatterns;
    if (matches(dir, patterns)) return; // its own config file says so

    const candidates = [];
    for (const entry of entries) {
      const { name } = entry;
      const folder = path.join(dir, name);
      if (!entry.isDirectory() || name === ".git" || matches(folder, patterns)) continue;

      const next = { dir: folder, inGit, patterns };
      if (include.length > 0) {
        if (matches(folder, include)) {
          found.set(folder, { reason: "--include", patterns, stats: look(folder) });
          continue;
        }
      } else if (dir !== home && !HOMES.test(path.dirname(dir))) {
        const rule = RULES.find((candidate) => candidate.names.includes(name));
        const reason = rule && proof(rule, folder, names);
        if (reason) {
          const stats = look(folder);
          candidates.push({ name, folder, reason, next, stats, unmistakable: rule.unmistakable });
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
          const needed = inGit ? await neededByGit(dir, candidates) : [];
          for (const candidate of candidates) {
            if (needed.includes(candidate)) {
              kept.add(candidate.folder);
              searchLater(candidate.next);
            } else {
              const { folder, reason, next, stats } = candidate;
              found.set(folder, { reason, patterns: next.patterns, stats });
            }
          }
        }),
      );
    }
  }

  const targets = [];
  for (const [folder, { reason, patterns, stats }] of found) {
    if (parentsOf(folder).some((parent) => found.has(parent))) continue;
    const { size, precious, unread } = measure(folder, namesInside(folder, patterns));
    if (precious || unread) {
      (unread ? unreadable : kept).add(folder);
      continue;
    }
    const now = look(folder);
    if (now?.isDirectory() && now.ino === stats?.ino) {
      targets.push({ path: folder, size, modified: now.mtime, reason, ino: now.ino });
    } // otherwise it is gone or was replaced since it was listed
    onProgress(searched.size);
    await breathe();
  }
  targets.sort((a, b) => b.size - a.size);
  return { targets, kept: [...kept].sort(), unreadable: [...unreadable].sort() };
}

/** What is at a path, without following a symlink there. Undefined when there is nothing. */
const look = (file) => fs.lstatSync(file, { throwIfNoEntry: false });

/** Deletes one scan result, unless something else took its place or a parent's place since. */
export async function remove(target) {
  const moved = fs.realpathSync.native(target.path) !== target.path;
  if (moved || look(target.path)?.ino !== target.ino) {
    throw new Error("it was moved or replaced after the scan");
  }
  await fs.promises.rm(target.path, { recursive: true, maxRetries: 3, retryDelay: 500 });
}

/**
 * Counts the bytes that deleting a folder gives back. A file with hard links elsewhere, such as in
 * the pnpm store, frees nothing, so it counts only when its last link is in the folder too.
 *
 * `precious` says that it holds something to keep. `unread` says that a part could not be checked.
 */
export function measure(folder, ignore = [], links = new Map()) {
  const total = { size: 0, precious: false, unread: false };
  try {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (PRECIOUS.includes(entry.name) || (ignore.length > 0 && matches(full, ignore))) {
        total.precious = true;
      }
      // Checked again, because a symlink can take its place after it was listed.
      if (entry.isDirectory() && look(full)?.isDirectory()) {
        const inner = measure(full, ignore, links);
        total.size += inner.size;
        total.precious ||= inner.precious;
        total.unread ||= inner.unread;
      } else {
        const stats = look(full);
        const file = stats?.nlink > 1 && `${stats.dev}:${stats.ino}`;
        if (file) links.set(file, (links.get(file) ?? 0) + 1);
        if (stats?.nlink === (links.get(file) ?? 1)) total.size += stats.size;
      }
    }
  } catch (error) {
    if (error.code !== "ENOENT") total.unread = true; // otherwise it was deleted meanwhile
  }
  return total;
}

function parentsOf(folder) {
  const parent = path.dirname(folder);
  return parent === folder ? [] : [parent, ...parentsOf(parent)];
}

/** Config files, ignored folders and a git folder above the start count too. */
function startAt(folder, ignore) {
  const dir = checkRoot(folder);
  const parents = parentsOf(dir);
  const patterns = [
    ...ignore,
    ...[dir, ...parents].flatMap((parent) => readPatterns(path.join(parent, RC_FILE))),
  ];
  for (const pattern of patterns) {
    if ([dir, ...parents].some((parent) => matches(parent, [pattern]))) {
      throw new Error(`Cannot search ${folder}: the ignore pattern "${pattern}" covers it`);
    }
  }
  return {
    dir,
    patterns,
    inGit: parents.some((parent) => fs.existsSync(path.join(parent, ".git"))),
  };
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

/** Names the file that shows a folder can be rebuilt, if there is one. */
function proof({ beside, inside, only }, folder, siblings) {
  if (beside) return beside.find((file) => siblings.has(file));
  if (!inside) return "tool cache";
  const names = fs.readdirSync(folder);
  return names.includes(inside) && names.every((name) => only.test(name)) ? inside : undefined;
}

/**
 * The candidates that hold files git tracks or, unless the name is unmistakable, does not ignore.
 * When git cannot answer, that is all of them.
 */
function neededByGit(dir, candidates) {
  // A scanned repository is not trusted: its config must not start programs, by any route.
  const settings = ["-c", "core.fsmonitor=false", "-c", "safe.bareRepository=explicit"];
  const env = trustedEnv({ GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1" });
  const list = ["ls-files", "-z", "-t", "--cached", "--others", "--exclude-standard"];
  const names = candidates.map(({ name }) => `:(icase)${name}`);
  const args = [
    "-C",
    dir,
    ...settings,
    ...list,
    "--directory",
    "--no-empty-directory",
    "--",
    ...names,
  ];
  // Started from the home folder: Windows would otherwise prefer a git.exe that sits in the project.
  const options = { cwd: os.homedir(), env, maxBuffer: Number.POSITIVE_INFINITY };
  return new Promise((resolve) => {
    execFile("git", args, options, (error, stdout) => {
      if (error) return resolve(candidates);
      const files = stdout.toLowerCase().split("\0"); // such as "h dist/a.js" or "? dist/"
      resolve(
        candidates.filter(({ name, unmistakable }) =>
          files.some(
            (file) =>
              `${file.slice(2)}/`.startsWith(`${name.toLowerCase()}/`) &&
              !(unmistakable && file.startsWith("?")),
          ),
        ),
      );
    });
  });
}
