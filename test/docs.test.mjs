import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { validateEntry } from "../scripts/lib/validate.mjs";
import { GOOD_SVG, assertCopy, taxonomy } from "./helpers.mjs";

const read = (path) => fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("README and pull request template", () => {
  const readme = read("README.md");

  it("has an example entry that passes the format checks", () => {
    const block = /```json\n([\s\S]*?)\n```/.exec(readme);
    assert.ok(block, "README has a json example");
    const entry = JSON.parse(block[1]);
    assert.notEqual(entry.slug, "askbots", "the example is a made up team");
    const problems = validateEntry({ entry, file: `entries/${entry.slug}.json`, taxonomy, author: entry.verification.github, logoSvg: GOOD_SVG });
    assert.deepEqual(problems, []);
  });

  it("follows the copy rules", () => {
    for (const file of ["README.md", ".github/pull_request_template.md"]) {
      // The README's title is the repository's name, an id.
      const text = read(file).replace(/^# altana-ecosystem\n/, "").replace(/```[\s\S]*?```/g, "");
      for (const paragraph of text.split(/\n\s*\n/)) assertCopy(paragraph);
    }
  });

  it("names the chains in order", () => {
    assert.match(readme, /BNB Chain, Ethereum and Celo/);
  });
});
