import path from "node:path";

/**
 * The environment for programs this tool starts. `npx` puts the project's own `node_modules/.bin`
 * first on PATH and passes its npm settings along, so a project could otherwise swap in its own
 * `git` or `pnpm`, or point a cache clean-up at another folder.
 */
export function trustedEnv(extra = {}, env = process.env) {
  const kept = Object.entries(env).filter(([name]) => !/^(npm|git)_/i.test(name));
  const clean = kept.map(([name, value]) => {
    if (name.toUpperCase() !== "PATH") return [name, value];
    const folders = value.split(path.delimiter);
    const trusted = folders.filter(
      (dir) => path.isAbsolute(dir) && !/[\\/]node_modules[\\/]/i.test(`${dir}${path.sep}`),
    );
    return [name, trusted.join(path.delimiter)];
  });
  return { ...Object.fromEntries(clean), ...extra };
}
