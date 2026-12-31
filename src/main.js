import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { cleanCaches } from "./caches.js";
import { globalConfigFile, readPatterns, resolvePattern, savePatterns } from "./ignore.js";
import { remove, scan } from "./scan.js";
import * as ui from "./terminal.js";

export { remove, scan };

const HELP = `Free disk space by deleting folders that your tools can rebuild.

Usage: reclaimspace [folders...] [options]

Searches the current folder unless you name others, then lets you choose what to delete.

Options:
  -d, --dry                 Show what would be deleted, and delete nothing
  -y, --yes                 Delete everything found, without asking
  -i, --ignore <patterns>   Leave these alone, for example "legacy,web/dist"
  -s, --save                Remember the --ignore patterns for every later run
  -c, --include <patterns>  Offer only these names, whatever they contain
  -dc, --deep-clean         Clear npm, pnpm, yarn and pip download caches too
  -h, --help                Show this help
  -v, --version             Show the version

A folder is offered only when a file next to it, such as package.json, shows that it
can be rebuilt. Folders that hold files git tracks or does not ignore are left alone.`;

const OPTIONS = {
  dry: { type: "boolean", short: "d" },
  yes: { type: "boolean", short: "y" },
  ui: { type: "boolean", short: "u" }, // the default since 0.1; still accepted
  "build-analysis": { type: "boolean", short: "b" }, // every row now shows its reason; still accepted
  ignore: { type: "string", short: "i", multiple: true },
  save: { type: "boolean", short: "s" },
  include: { type: "string", short: "c", multiple: true },
  "deep-clean": { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
};
const ALIASES = new Map([
  ["-dc", "--deep-clean"],
  ["--dry-run", "--dry"],
]);

/** Runs the command line tool. Sets process.exitCode to 1 when anything went wrong. */
export async function run(cwd = process.cwd(), argv = process.argv.slice(2)) {
  let freed = 0;
  const onInterrupt = () => {
    console.log(`\nStopped. Reclaimed ${ui.formatSize(freed)}.`);
    process.exit(130);
  };
  process.once("SIGINT", onInterrupt);
  try {
    await main(cwd, argv, (size) => {
      freed += size;
    });
  } catch (error) {
    ui.status();
    console.error(ui.red(`Error: ${ui.printable(error.message)}`));
    process.exitCode = 1;
  } finally {
    process.off("SIGINT", onInterrupt);
  }
}

async function main(cwd, argv, onFreed) {
  const { values: options, positionals } = parseArgs({
    args: argv.map((arg) => ALIASES.get(arg) ?? arg),
    options: OPTIONS,
    allowPositionals: true,
  });
  if (options.help) return console.log(HELP);
  if (options.version) return console.log(version());

  const ignore = patternList("ignore", options.ignore).map((p) => resolvePattern(p, cwd));
  const include = patternList("include", options.include);
  if (positionals.includes("")) throw new Error("A folder name is empty");
  if (options.save) {
    if (!ignore.length) throw new Error("--save needs --ignore, as in: --ignore legacy --save");
    console.log(`Saved to ${savePatterns(ignore)}`);
  }

  // On its own, --deep-clean only clears caches.
  const cachesOnly = options["deep-clean"] && !positionals.length && !options.dry && !options.yes;
  if (!cachesOnly) {
    const folders = positionals.length ? positionals.map((dir) => path.resolve(cwd, dir)) : [cwd];
    const saved = readPatterns(globalConfigFile());
    const result = await scan(folders, {
      ignore: [...saved, ...ignore],
      include,
      onProgress: (searched) => ui.status(`Searching... ${ui.count(searched)}`),
    });
    ui.status();
    const quit = await cleanFolders(result, options, fs.realpathSync.native(cwd), onFreed);
    if (quit) return;
  }
  // Last, because pnpm can drop a package only after the projects that used it are clean.
  if (options["deep-clean"]) await cleanCachesAndReport(options.dry, onFreed);
}

/** Resolves to true when the user chose nothing, which also stops the cache clean-up. */
async function cleanFolders({ targets, kept, unreadable }, options, cwd, onFreed) {
  const show = (folder) => {
    const relative = path.relative(cwd, folder);
    return ui.printable(relative.startsWith("..") ? folder : relative);
  };
  const list = (folders) =>
    folders.slice(0, 5).map(show).join(", ") +
    (folders.length > 5 ? ` and ${folders.length - 5} more` : "");
  if (kept.length > 0) {
    console.log(ui.dim(`Left alone, because they may hold your own files: ${list(kept)}`));
  }
  if (unreadable.length > 0) {
    process.exitCode = 1;
    console.error(`Left alone, because they could not be read: ${list(unreadable)}`);
  }
  if (targets.length === 0) return console.log("Nothing to clean up.");

  const reasonWidth = Math.max(12, ...targets.map((target) => target.reason.length));
  const row = (size, modified, reason, folder) =>
    `${size.padEnd(9)}  ${modified.padEnd(10)}  ${reason.padEnd(reasonWidth)}  ${folder}`;
  const rows = targets.map((target) => {
    const modified = target.modified.toLocaleDateString("sv-SE"); // 2026-12-31
    const label = row(ui.formatSize(target.size), modified, target.reason, show(target.path));
    return { ...target, label };
  });
  const asks = !options.dry && (options.ui || !options.yes);
  const header = ui.dim(row("Size", "Modified", "Rebuilt from", "Folder"));

  if (asks && ui.interactive) {
    const chosen = await ui.choose(rows, header);
    if (!chosen?.length) {
      console.log("Nothing deleted.");
      return true;
    }
    return deleteRows(chosen, onFreed);
  }
  if (!asks && !options.dry) return deleteRows(rows, onFreed);

  console.log(header);
  for (const { label } of rows) console.log(label);
  const total = `${ui.count(rows.length)}, ${ui.formatSize(sum(rows))}`;
  console.log(ui.bold(`${total} can be reclaimed. Nothing was deleted.`));
  if (asks) throw new Error("No terminal to ask in. Add --yes to delete, or --dry to only look.");
}

async function deleteRows(rows, onFreed) {
  const deleted = [];
  await ui.withoutKeyboard(async () => {
    for (const target of rows) {
      try {
        ui.status(`Deleting ${target.label}`);
        await remove(target);
        ui.status();
        deleted.push(target);
        onFreed(target.size);
        console.log(`${ui.green("Deleted")}  ${target.label}`);
      } catch (error) {
        ui.status();
        process.exitCode = 1;
        const why = ui.printable(error.message);
        console.error(`${ui.red("Failed")}   ${target.label}\n         ${why}`);
      }
    }
  });
  const freed = ui.formatSize(sum(deleted));
  console.log(ui.bold(`Reclaimed ${freed} from ${ui.count(deleted.length)}.`));
}

async function cleanCachesAndReport(dry, onFreed) {
  const total = await cleanCaches({
    dry,
    onResult({ name, size, error, skipped }) {
      if (!dry) onFreed(size);
      if (error) process.exitCode = 1;
      let result = ui.formatSize(size);
      if (error) result = ui.red(ui.printable(error.message));
      if (skipped) result = ui.dim(`skipped: ${ui.printable(skipped.message)}`);
      console.log(`${name.padEnd(4)} cache  ${result}`);
    },
  });
  const verb = dry ? "can be reclaimed" : "reclaimed";
  console.log(ui.bold(`${ui.formatSize(total)} ${verb} from package manager caches.`));
}

const sum = (rows) => rows.reduce((total, { size }) => total + size, 0);

/** Splits "a, b". An empty value is an error: an unset shell variable must not widen the clean-up. */
function patternList(name, values = []) {
  return values.flatMap((value) => {
    const patterns = value.split(",").map((part) => part.trim());
    if (patterns.includes("")) throw new Error(`--${name} has an empty pattern: "${value}"`);
    return patterns;
  });
}

function version() {
  return JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
}
