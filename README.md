# ReclaimSpace

[![npm version](https://img.shields.io/npm/v/reclaimspace.svg)](https://www.npmjs.com/package/reclaimspace)
[![npm downloads](https://img.shields.io/npm/dt/reclaimspace.svg)](https://www.npmjs.com/package/reclaimspace)
[![license](https://img.shields.io/npm/l/reclaimspace.svg)](./LICENSE)

Free disk space by deleting the folders your tools can rebuild: `node_modules`, build output, virtual environments and caches. No dependencies.

```bash
npx reclaimspace
```

It searches the current folder and shows what it found, largest first. You choose what goes.

```
      Size       Modified    Rebuilt from  Folder
> [x] 412.3 MB   2026-11-02  package.json  shop/node_modules
  [ ] 96.0 MB    2026-12-18  package.json  shop/.next
  [ ] 51.7 MB    2026-09-30  Cargo.toml    parser/target
  1 of 3
  Space select   a all   i invert   q quit   Enter delete 1 folder, 412.3 MB
```

## Usage

```bash
npx reclaimspace                        # choose from a list
npx reclaimspace ~/code ~/work          # search other folders
npx reclaimspace --dry                  # only show what would be deleted
npx reclaimspace --yes                  # delete everything found, without asking
npx reclaimspace --ignore "legacy,web/dist"
npx reclaimspace --include "tmp-*"      # offer only these names
npx reclaimspace --deep-clean           # clear npm, pnpm, yarn and pip download caches
```

| Option | Short | What it does |
| --- | --- | --- |
| `--dry` | `-d` | Show what would be deleted, and delete nothing. Wins over `--yes`. |
| `--yes` | `-y` | Delete everything found, without asking. |
| `--ignore <patterns>` | `-i` | Leave these alone. |
| `--save` | `-s` | Remember the `--ignore` patterns for every later run. |
| `--include <patterns>` | `-c` | Offer only these names, whatever they contain. Skips the safety checks below, apart from `.git`. |
| `--deep-clean` | `-dc` | Clear package manager caches. On its own it does only that; with `--yes`, `--dry` or a folder it runs after the clean-up. |
| `--help`, `--version` | `-h`, `-v` | |

It exits with 1 if anything went wrong, including a folder that could not be deleted.

## What it will and won't delete

A name is not enough. A folder is offered only when a file shows that it can be rebuilt:

| Folder | Offered when |
| --- | --- |
| `node_modules` | `package.json` is next to it |
| `.angular` `.astro` `.cache` `.docusaurus` `.eleventy-cache` `.expo` `.gatsby-cache` `.next` `.nuxt` `.nx` `.nyc_output` `.output` `.parcel-cache` `.react-router` `.remix` `.rollup.cache` `.shopify` `.solid` `.svelte-kit` `.swc` `.tanstack` `.turbo` `.vite` `.vite-ssg-temp` `.wwebjs_cache` `storybook-static` | `package.json` is next to it |
| `dist` `build` `out` `coverage` | `package.json`, `pyproject.toml`, `setup.py` or `build.gradle(.kts)` is next to it, and git ignores it |
| `target` | `Cargo.toml` or `pom.xml` is next to it, and git ignores it |
| `vendor` | `composer.json` or `go.mod` is next to it, and git ignores it |
| `venv` `.venv` `env` | it contains `pyvenv.cfg` |
| `__pycache__` `.pytest_cache` `.mypy_cache` `.ruff_cache` `.tox` `htmlcov` | always |

It also:

- never offers a folder that holds files git tracks, and tells you which ones it left alone;
- never searches hidden folders, installed apps or `node_modules`, so global tools and editor extensions stay whole;
- never offers anything directly inside your home folder;
- never follows symlinks, and refuses to search a whole disk;
- never deletes without `--yes` when there is no terminal to ask in.

Outside a git repository there is nothing to ask git, so for `dist`, `build` and the like the file next to it decides. Look at `--dry` first if you keep hand-written files in folders with those names.

Sizes are what you get back. Files that pnpm or bun hard-link from their store free nothing until the store is cleaned, so they are not counted; add `--deep-clean` to clean the store as well.

## Leaving folders alone

Put a `.reclaimspacerc` file in a project, one pattern per line. It applies to that folder and everything below it.

```
# any folder with this name
legacy
# the end of a path
web/dist
# * matches within a name, ** matches any number of folders
packages/*/build
```

`--ignore "legacy" --save` writes to a global file instead: `~/.config/reclaimspace/.reclaimspacerc` on Linux, `~/Library/Application Support/reclaimspace/.reclaimspacerc` on macOS, `%APPDATA%\reclaimspace\.reclaimspacerc` on Windows.

## Use it from code

```js
import { scan, remove } from "reclaimspace";

const { targets } = await scan(["/home/me/code"], { ignore: ["legacy"] });
for (const target of targets) {
  console.log(target.path, target.size, target.reason);
  // await remove(target);
}
```

## Contributing

```bash
pnpm install
pnpm test          # Node's own test runner, on throwaway folders
pnpm test:docker   # the packed package, installed in clean containers
pnpm check         # format and lint
```

`src/rules.js` lists what may be deleted. See [CONTRIBUTING.md](./CONTRIBUTING.md) and the [CHANGELOG](./CHANGELOG.md).

## License

[ISC](./LICENSE)
