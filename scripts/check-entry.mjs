#!/usr/bin/env node
/**
 * Runs every listing check on one entry, the same way the bot does on a pull
 * request, and prints the report the bot would post.
 *
 *   node scripts/check-entry.mjs entries/<slug>.json [--author <github username>]
 *
 * Without --author, the check uses verification.github as the username and
 * skips the rules that need to know who opens the pull request. Set
 * GITHUB_TOKEN to raise the GitHub API limit for the github-org method.
 *
 * Exit code: 0 pass, 1 fail, 2 a service could not be reached.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkEntry } from "./lib/check.mjs";
import { ROOT, readEntryFiles, readLogo, readTaxonomy } from "./lib/files.mjs";
import { renderReport } from "./lib/report.mjs";
import { SLUG_PATTERN } from "./lib/validate.mjs";

const USAGE = "Usage: node scripts/check-entry.mjs entries/<slug>.json [--author <github username>]";

/** @param {string[]} argv */
export function parseArgs(argv) {
  const args = { file: /** @type {string | null} */ (null), author: /** @type {string | null} */ (null), help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--author") args.author = argv[++i] ?? null;
    else if (arg.startsWith("--author=")) args.author = arg.slice("--author=".length);
    else if (!args.file) args.file = arg;
    else throw new Error(`Unexpected argument: ${arg}`);
  }
  return args;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(/** @type {Error} */ (err).message);
    console.error(USAGE);
    process.exit(2);
  }
  if (args.help || !args.file) {
    console.log(USAGE);
    process.exit(args.help ? 0 : 2);
  }

  const absolute = path.resolve(args.file);
  const name = path.basename(absolute);
  const file = `entries/${name}`;
  const taxonomy = readTaxonomy();

  let entry;
  let parseError;
  let readError;
  try {
    const text = fs.readFileSync(absolute, "utf8");
    try {
      entry = JSON.parse(text);
    } catch (err) {
      parseError = /** @type {Error} */ (err).message;
    }
  } catch {
    readError = `Could not read ${args.file}.`;
  }

  const slug = entry && typeof entry.slug === "string" && SLUG_PATTERN.test(entry.slug) ? entry.slug : name.replace(/\.json$/, "");
  const logoSvg = SLUG_PATTERN.test(slug) ? readLogo(slug, path.resolve(path.dirname(absolute), "..")) ?? readLogo(slug, ROOT) : null;
  const others = readEntryFiles().filter((f) => f.entry !== undefined && f.file !== file);

  const result = await checkEntry({
    entry,
    file,
    parseError,
    readError,
    taxonomy,
    others: others.map(({ file: f, entry: e }) => ({ file: f, entry: e })),
    author: args.author,
    logoSvg,
    githubToken: process.env.GITHUB_TOKEN || undefined,
  });

  console.log(renderReport({ results: [result], outcome: result.outcome, mode: "local" }));
  process.exit({ pass: 0, fail: 1, error: 2 }[result.outcome]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error(err);
    process.exit(2);
  });
}
