// Finds every example command in the guides and turns it into checkable calls.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "../../scripts/lib/args.mjs";
import { ROOT } from "./cli.mjs";

export const DOCS = ["SKILL.md", "README.md", "ADVANCED.md", ...readdirSync(join(ROOT, "references")).map((f) => `references/${f}`)];
export const read = (file) => readFileSync(join(ROOT, file), "utf8");

export function fences(file) {
  const found = [];
  let open = null, heading = "";
  read(file).split("\n").forEach((line, i) => {
    const m = /^(\s*)```(\w*)/.exec(line);
    if (m && !open) open = { file, line: i + 2, lang: m[2], heading, text: "" };
    else if (m) { found.push(open); open = null; }
    else if (open) open.text += `${line}\n`;
    else if (/^#+ /.test(line)) heading = line;
  });
  return found;
}

// Splits shell text into commands, and each command into words. Understands
// quotes, comments, continued lines and pipes, which is all the guides use.
function shell(text) {
  const commands = [];
  let words = [], word = null, line = 1, start = 1;
  const endWord = () => { if (word !== null) words.push(word); word = null; };
  const endCommand = (pipe) => { endWord(); if (words.length) commands.push({ words, line: start, pipe }); words = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n") { line++; endCommand(false); start = line; continue; }
    if (c === "\\" && text[i + 1] === "\n") { i++; line++; endWord(); continue; }
    if (c === "'" || c === '"') {
      const end = text.indexOf(c, i + 1);
      const quoted = text.slice(i + 1, end);
      word = (word ?? "") + quoted;
      line += quoted.split("\n").length - 1;
      i = end;
      continue;
    }
    if (c === "#" && word === null) { while (text[i + 1] !== "\n" && i + 1 < text.length) i++; continue; }
    if (c === "|") { endCommand(true); continue; }
    if (/\s/.test(c)) { endWord(); continue; }
    word = (word ?? "") + c;
  }
  endCommand(false);
  return commands;
}

// Placeholders are bare capitals such as POOL_ID, standing for a number.
const fill = (json) => json.replace(/(?<=[[,:]\s*)[A-Z][A-Z0-9_]+(?=\s*[\],}])/g, "1");

export function examples(file) {
  const found = [];
  let jsonBlock = null; // the last JSON block, which @file.json refers to
  for (const fence of fences(file)) {
    if (fence.lang === "json") jsonBlock = fence.text;
    if (!["bash", "sh"].includes(fence.lang)) continue;
    let piped = null;
    for (const { words, line, pipe } of shell(fence.text)) {
      const at = words.findIndex((w) => /truenas\.mjs$/.test(w));
      const where = `${file}:${fence.line + line - 1}`;
      if (at < 0) { piped = pipe && ["echo", "printf", "cat"].includes(words[0]) ? words.at(-1) : null; found.push({ where, fence, words }); continue; }
      const argv = words.slice(at + 1);
      const example = { where, fence, words, argv, calls: [] };
      try {
        const args = parseArgs(argv);
        example.args = args;
        const json = (source) => JSON.parse(fill(source === "-" ? piped : source.startsWith("@") ? jsonBlock : source));
        if (args.mode === "query") example.calls.push({ method: args.method, params: [args.filters, args.options], job: false });
        else if (args.mode === "batch") example.calls.push(...json(args.source));
        else if (args.mode === "raw") example.calls.push(json("-"));
        else if (["call", "job", "upload", "download"].includes(args.mode)) {
          example.calls.push({ method: args.method, params: args.params ? json(args.params) : [], job: args.mode === "job", file: ["upload", "download"].includes(args.mode) });
        }
      } catch (e) { example.error = e.message; }
      found.push(example);
      piped = null;
    }
  }
  return found;
}
