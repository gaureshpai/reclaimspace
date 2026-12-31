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

/** Patterns from a config file, one per line. A missing file means no patterns. */
export function readPatterns(file) {
  try {
    const lines = fs
      .readFileSync(file, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim());
    return lines.filter((line) => line && !line.startsWith("#"));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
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
  if (added.length > 0) fs.appendFileSync(file, `\n${added.join("\n")}\n`);
  return file;
}
