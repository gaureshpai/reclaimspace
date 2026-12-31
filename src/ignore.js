import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const RC_FILE = ".reclaimspacerc";

/**
 * Wildcard match without regular expressions, so no pattern can make it hang.
 * Used for the letters of a name (`*`) and for the folders of a path (`**`).
 */
function wildcard(items, pattern, star, same) {
  let item = 0;
  let part = 0;
  let starAt = -1;
  let retryFrom = 0;
  while (item < items.length) {
    if (pattern[part] === star) {
      starAt = part++;
      retryFrom = item;
    } else if (part < pattern.length && same(items[item], pattern[part])) {
      item++;
      part++;
    } else if (starAt >= 0) {
      part = starAt + 1;
      item = ++retryFrom;
    } else {
      return false;
    }
  }
  while (pattern[part] === star) part++;
  return part === pattern.length;
}

const sameLetter = (letter, glob) => glob === "?" || glob === letter;
const sameFolder = (name, glob) => wildcard(name, glob, "*", sameLetter);

/** `dist` matches that name at any depth; `web/dist` matches the end of the path. Case is ignored. */
export function matches(fullPath, patterns) {
  const folders = fullPath.toLowerCase().split(path.sep);
  return patterns.some((pattern) => {
    const globs = pattern.toLowerCase().split(/[\\/]/).filter(Boolean);
    return globs.length > 0 && wildcard(folders, ["**", ...globs], "**", sameFolder);
  });
}

/** The patterns that name something inside a folder, as `dist/keep` does for `dist`. */
export function namesInside(folder, patterns) {
  return patterns.filter((pattern) => {
    const globs = pattern.split(/[\\/]/).filter(Boolean);
    return globs.some((glob, i) => {
      const start = globs.slice(0, i + 1).join("/");
      return i < globs.length - 1 && glob !== "**" && matches(folder, [start]);
    });
  });
}

/** Turns `./x`, `../x` and paths through symlinks into the real path, which is what gets compared. */
export function resolvePattern(pattern, base = "") {
  const full = /^\.\.?([\\/]|$)/.test(pattern) ? path.resolve(base, pattern) : pattern;
  try {
    return path.isAbsolute(full) ? fs.realpathSync.native(full) : full;
  } catch {
    return full;
  }
}

function readText(file) {
  try {
    const raw = fs.readFileSync(file);
    return raw.toString(raw[0] === 0xff ? "utf16le" : "utf8"); // Windows PowerShell writes UTF-16
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

/** Patterns from a config file, one per line. A missing file means no patterns. */
export function readPatterns(file) {
  return readText(file)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => resolvePattern(line, path.dirname(file)));
}

export function globalConfigFile(platform = process.platform, env = process.env) {
  const home = os.homedir();
  let dir = env.XDG_CONFIG_HOME || path.join(home, ".config");
  if (platform === "win32") dir = env.APPDATA || path.join(home, "AppData", "Roaming");
  if (platform === "darwin") dir = path.join(home, "Library", "Application Support");
  return path.join(dir, "reclaimspace", RC_FILE);
}

/** Adds patterns to the global config file and returns its path. */
export function savePatterns(patterns) {
  const file = globalConfigFile();
  const saved = readPatterns(file);
  const added = patterns.filter((pattern) => !saved.includes(pattern));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (added.length > 0) fs.writeFileSync(file, `${readText(file)}\n${added.join("\n")}\n`);
  return file;
}
