#!/usr/bin/env node
/**
 * Offline format check of every entry and its logo. No network: CI runs it
 * on every pull request and push.
 *
 *   node scripts/validate-all.mjs
 *
 * Exit code: 0 when every entry is valid, 1 otherwise.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ROOT, readEntryFiles, readLogo, readTaxonomy } from "./lib/files.mjs";
import { COVER_PATTERN, LOGO_PICTURE_PATTERN, SLUG_PATTERN, validateEntry } from "./lib/validate.mjs";

/** Covers come from maintainers, so this only guards against mistakes. */
export const COVER_MAX_BYTES = 1024 * 1024;
const COVER_MAGIC = {
  png: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpg: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  webp: (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
};

/**
 * Problems with a cover file on disk: missing, too large, or not the image
 * its name says.
 * @param {string} cover  e.g. covers/lumen-labs.png
 * @param {string} root
 */
/** A picture logo stays small: it shows at 72 pixels at most. */
export const LOGO_PICTURE_MAX_BYTES = 200 * 1024;

/**
 * Problems with a picture logo on disk: missing, too large, or not the image
 * its name says.
 * @param {string} logo  e.g. logos/lumen-labs.png
 */
export function checkLogoPicture(logo, root = ROOT) {
  const match = LOGO_PICTURE_PATTERN.exec(logo);
  if (!match) return [];
  const file = path.join(root, logo);
  if (!fs.existsSync(file)) return [{ field: "logo", message: `${logo} is missing.`, fix: "Add the picture, or point logo at an SVG." }];
  const bytes = fs.readFileSync(file);
  const problems = [];
  if (bytes.length > LOGO_PICTURE_MAX_BYTES) problems.push({ field: "logo", message: `${logo} is ${Math.ceil(bytes.length / 1024)} KB.`, fix: "Keep it at 200 KB or less." });
  if (!COVER_MAGIC[match[2]](bytes)) problems.push({ field: "logo", message: `${logo} is not a ${match[2]} image.`, fix: "Save it in the format its name ends with." });
  return problems;
}

export function checkCoverFile(cover, root = ROOT) {
  const match = COVER_PATTERN.exec(cover);
  if (!match) return [];
  const file = path.join(root, cover);
  if (!fs.existsSync(file)) return [{ field: "cover", message: `${cover} is missing.`, fix: "Add the image, or remove cover from the entry." }];
  const bytes = fs.readFileSync(file);
  const problems = [];
  if (bytes.length > COVER_MAX_BYTES) problems.push({ field: "cover", message: `${cover} is ${Math.ceil(bytes.length / 1024)} KB.`, fix: "Keep it at 1 MB or less." });
  if (!COVER_MAGIC[match[2]](bytes)) problems.push({ field: "cover", message: `${cover} is not a ${match[2]} image.`, fix: "Save it in the format its name ends with." });
  return problems;
}

/**
 * @param {string} [root]
 * @returns {{ file: string, problems: import("./lib/util.mjs").Problem[] }[]}
 */
export function validateAll(root = ROOT) {
  const taxonomy = readTaxonomy(root);
  const files = readEntryFiles(root);
  const others = files.filter((f) => f.entry !== undefined).map((f) => ({ file: f.file, entry: f.entry }));
  const results = files.map(({ file, entry, parseError }) => {
    if (parseError) {
      return { file, problems: [{ field: null, message: `${file} is not valid JSON: ${parseError}.`, fix: "Fix the JSON." }] };
    }
    const slug = entry && typeof entry.slug === "string" && SLUG_PATTERN.test(entry.slug) ? entry.slug : null;
    const logoSvg = slug ? readLogo(slug, root) : null;
    const problems = validateEntry({ entry, file, taxonomy, others, logoSvg });
    if (typeof entry?.cover === "string") problems.push(...checkCoverFile(entry.cover, root));
    if (typeof entry?.logo === "string" && LOGO_PICTURE_PATTERN.test(entry.logo)) problems.push(...checkLogoPicture(entry.logo, root));
    return { file, problems };
  });

  // A logo with no entry is never shown and only adds weight.
  const slugs = new Set(others.map((o) => o.entry?.slug));
  const logosDir = path.join(root, "logos");
  const pictureLogos = new Set(others.map((o) => o.entry?.logo).filter((logo) => typeof logo === "string" && LOGO_PICTURE_PATTERN.test(logo)));
  for (const name of fs.existsSync(logosDir) ? fs.readdirSync(logosDir) : []) {
    if (LOGO_PICTURE_PATTERN.test(`logos/${name}`) && !pictureLogos.has(`logos/${name}`)) {
      results.push({ file: `logos/${name}`, problems: [{ field: null, message: `logos/${name} has no entry.`, fix: "Remove it, or set logo in the entry it belongs to." }] });
    }
  }
  const logos = fs.existsSync(logosDir) ? fs.readdirSync(logosDir).filter((name) => name.endsWith(".svg")) : [];
  for (const name of logos) {
    if (!slugs.has(name.replace(/\.svg$/, ""))) {
      results.push({ file: `logos/${name}`, problems: [{ field: null, message: `logos/${name} has no entry.`, fix: "Remove it, or add the entry it belongs to." }] });
    }
  }
  // Likewise a cover no entry points at.
  const covers = new Set(others.map((o) => o.entry?.cover).filter(Boolean));
  const coversDir = path.join(root, "covers");
  const coverFiles = fs.existsSync(coversDir) ? fs.readdirSync(coversDir).filter((name) => !name.startsWith(".")) : [];
  for (const name of coverFiles) {
    if (!covers.has(`covers/${name}`)) {
      results.push({ file: `covers/${name}`, problems: [{ field: null, message: `covers/${name} has no entry.`, fix: "Remove it, or set cover in the entry it belongs to." }] });
    }
  }
  return results;
}

function main() {
  const results = validateAll();
  let failed = 0;
  for (const { file, problems } of results) {
    if (problems.length === 0) {
      console.log(`ok    ${file}`);
      continue;
    }
    failed++;
    console.log(`FAIL  ${file}`);
    for (const problem of problems) console.log(`      ${problem.message} ${problem.fix}`);
  }
  const entries = results.filter((r) => r.file.startsWith("entries/")).length;
  console.log(failed ? `\n${failed} of ${results.length} files have problems.` : `\nAll ${entries} entries are valid.`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();
