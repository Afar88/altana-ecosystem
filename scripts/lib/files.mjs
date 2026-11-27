/**
 * Reads the registry from disk: taxonomy.json and every entry with its file
 * name. Used by the local CLI, validate-all and the bot (which reads only its
 * own base branch checkout from disk, never the pull request).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The repository root. */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** @param {string} [root] */
export function readTaxonomy(root = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, "taxonomy.json"), "utf8"));
}

/**
 * Every entries/*.json file, parsed when possible.
 * @param {string} [root]
 * @returns {{ file: string, entry?: any, parseError?: string }[]}
 */
export function readEntryFiles(root = ROOT) {
  const dir = path.join(root, "entries");
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => {
      const file = `entries/${name}`;
      try {
        return { file, entry: JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) };
      } catch (err) {
        return { file, parseError: /** @type {Error} */ (err).message };
      }
    });
}

/**
 * The logo text for a slug, or null when there is no such file.
 * @param {string} slug
 * @param {string} [root]
 */
export function readLogo(slug, root = ROOT) {
  const file = path.join(root, "logos", `${slug}.svg`);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}
