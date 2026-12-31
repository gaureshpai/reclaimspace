const NODE = ["package.json"];
const PROJECT = [...NODE, "pyproject.toml", "setup.py", "build.gradle", "build.gradle.kts"];

/**
 * What may be offered for deletion. A folder needs one of these names AND proof that it can be rebuilt:
 *   beside    one of these files sits next to the folder
 *   inside    one of these files sits in the folder
 *   ambiguous people also give hand-written folders this name, so git has to ignore it as well
 */
export const RULES = [
  { names: ["node_modules"], beside: NODE },
  {
    names: [
      ".angular",
      ".astro",
      ".cache",
      ".docusaurus",
      ".eleventy-cache",
      ".expo",
      ".gatsby-cache",
      ".next",
      ".nuxt",
      ".nx",
      ".nyc_output",
      ".output",
      ".parcel-cache",
      ".react-router",
      ".remix",
      ".rollup.cache",
      ".shopify",
      ".solid",
      ".svelte-kit",
      ".swc",
      ".tanstack",
      ".turbo",
      ".vite",
      ".vite-ssg-temp",
      ".wwebjs_cache",
      "storybook-static",
    ],
    beside: NODE,
  },
  { names: ["dist", "build", "out", "coverage"], beside: PROJECT, ambiguous: true },
  { names: ["target"], beside: ["Cargo.toml", "pom.xml"], ambiguous: true },
  { names: ["vendor"], beside: ["composer.json", "go.mod"], ambiguous: true },
  { names: ["venv", ".venv", "env"], inside: ["pyvenv.cfg"] },
  { names: ["__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", "htmlcov"] },
];

/** Folders that are never searched. They hold installed software, not projects. */
export const SKIP = [
  ".*", // .git, .nvm, .vscode-server and so on
  "node_modules",
  "vendor",
  "site-packages",
  "dist-packages",
  "*@v*", // Go's module cache
  "*.app/Contents", // macOS apps
  "resources/app", // unpacked desktop apps, such as VS Code
  "Users/*/Library",
  "AppData",
];
