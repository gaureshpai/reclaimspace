import readline from "node:readline";

const { stdin, stdout } = process;

export const interactive = Boolean(stdin.isTTY && stdout.isTTY);

const useColor = stdout.isTTY && !process.env.NO_COLOR && process.env.TERM !== "dumb";
const style = (open, close) => (text) => (useColor ? `\x1b[${open}m${text}\x1b[${close}m` : text);
export const bold = style(1, 22);
export const dim = style(2, 22);
export const green = style(32, 39);
export const red = style(31, 39);

/** Folder names can hold escape codes that rewrite the screen, so control characters are replaced. */
export const printable = (text) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "\uFFFD");

export function formatSize(bytes) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return `${unit === 0 ? bytes : bytes.toFixed(1)} ${units[unit]}`;
}

export const count = (n, word = "folder") => `${n} ${word}${n === 1 ? "" : "s"}`;

let statusShownAt = 0;

/** A line that replaces itself while work goes on. Call with no text to remove it. */
export function status(text) {
  if (!stdout.isTTY) return;
  if (text && Date.now() - statusShownAt < 100) return;
  statusShownAt = text ? Date.now() : 0;
  stdout.write(`\r\x1b[K${text ? dim(text.slice(0, (stdout.columns || 80) - 1)) : ""}`);
}

/** Runs a job while ignoring typed keys, apart from Ctrl+C. */
export async function withoutKeyboard(job) {
  if (!interactive) return job();
  const onData = (data) => data.includes(3) && process.emit("SIGINT");
  stdin.setRawMode(true).on("data", onData).resume();
  try {
    return await job();
  } finally {
    stdin.setRawMode(false).off("data", onData).pause();
  }
}

/**
 * A checklist. Resolves with the chosen rows, or null when the user quits.
 * @param {{size: number, label: string}[]} rows
 * @param {string} header Column titles for the labels.
 */
export function choose(rows, header) {
  const chosen = new Set();
  let cursor = 0;
  let top = 0;
  let drawn = 0;

  function draw() {
    const height = Math.max(1, Math.min(rows.length, (stdout.rows || 24) - 5));
    top = Math.min(Math.max(top, cursor - height + 1), cursor);
    const lines = rows.slice(top, top + height).map((row, i) => {
      const index = top + i;
      const line = `${index === cursor ? ">" : " "} [${chosen.has(index) ? "x" : " "}] ${row.label}`;
      if (index === cursor) return bold(line);
      return chosen.has(index) ? green(line) : line;
    });
    const size = [...chosen].reduce((sum, index) => sum + rows[index].size, 0);
    const enter = chosen.size ? `delete ${count(chosen.size)}, ${formatSize(size)}` : "quit";
    lines.unshift(`      ${header}`);
    lines.push(dim(`  ${cursor + 1} of ${rows.length}`));
    lines.push(`  Space select   a all   i invert   q quit   ${bold(`Enter ${enter}`)}`);
    // Hide the cursor and turn off line wrapping, so that one row always takes one line.
    erase();
    stdout.write(`\x1b[?25l\x1b[?7l${lines.join("\n")}\n`);
    drawn = lines.length;
  }

  function erase() {
    if (drawn > 0) stdout.write(`\x1b[${drawn}A\x1b[J`);
  }

  const restore = () => stdout.write("\x1b[?25h\x1b[?7h");

  return new Promise((resolve) => {
    function finish(result) {
      stdin.off("keypress", onKey);
      stdin.setRawMode(false).pause();
      erase();
      process.off("exit", restore);
      restore();
      resolve(result);
    }

    function onKey(_text, key) {
      const all = rows.keys();
      if ((key.ctrl && key.name === "c") || key.name === "q" || key.name === "escape") {
        return finish(null);
      }
      if (key.name === "return" || key.name === "enter") {
        return finish(rows.filter((_row, index) => chosen.has(index)));
      }
      if (key.name === "up" || key.name === "k") cursor = (cursor || rows.length) - 1;
      if (key.name === "down" || key.name === "j") cursor = (cursor + 1) % rows.length;
      if (key.name === "space") toggle(cursor);
      if (key.name === "i") [...all].forEach(toggle);
      if (key.name === "a") {
        const everything = chosen.size === rows.length;
        for (const index of all) everything ? chosen.delete(index) : chosen.add(index);
      }
      draw();
    }

    const toggle = (index) => (chosen.has(index) ? chosen.delete(index) : chosen.add(index));

    process.once("exit", restore); // for a signal that ends the program from outside
    readline.emitKeypressEvents(stdin);
    stdin.setRawMode(true).on("keypress", onKey).resume();
    draw();
  });
}
