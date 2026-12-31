const NODE = ["package.json"];
const PROJECT = [...NODE, "pyproject.toml", "setup.py", "build.gradle", "build.gradle.kts"];

/**
 * What may be offered for deletion. A folder needs one of these names AND proof that it can be rebuilt:
 *   beside     one of these files sits next to the folder
 *   inside     this file sits in the folder, along with nothing but the names in `only`
 * In a git repository, git also has to ignore it. `unmistakable` names are exempt from that, because
 * people do forget to ignore them, but no folder is offered when git tracks a file in it.
 */
export const RULES = [
  { names: ["node_modules"], beside: NODE, unmistakable: true },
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
  { names: ["dist", "build", "out", "coverage"], beside: PROJECT },
  { names: ["target"], beside: ["Cargo.toml", "pom.xml"] },
  { names: ["vendor"], beside: ["composer.json", "go.mod"] },
  {
    names: ["venv", ".venv", "env"],
    inside: "pyvenv.cfg",
    // Anything else in there is the user's own: some people start a project inside its environment.
    only: /^(pyvenv\.cfg|bin|scripts|include|lib|lib64|share|etc|man|\.gitignore|\.lock|cachedir\.tag)$/i,
  },
  {
    names: ["__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".tox", "htmlcov"],
    unmistakable: true,
  },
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
