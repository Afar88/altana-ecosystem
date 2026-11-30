/**
 * Turns check results into the markdown report the bot posts on a pull
 * request and the local CLI prints. Pure.
 *
 * Every bot comment starts with a hidden marker:
 *
 *   <!-- altana-ecosystem-check result=pass|fail|error slug=<slug> -->
 *
 * Failed attempts are counted from these markers, so the marker is always the
 * first line and only the first line is read back.
 */
import { METHOD_LABELS } from "./domain.mjs";
import { code } from "./util.mjs";

/** @typedef {import("./util.mjs").Problem} Problem */
/** @typedef {import("./check.mjs").EntryResult} EntryResult */

export const MAX_ATTEMPTS = 3;
/** The contact form on the site, which sends the message itself, so the address is never posted here. */
export const CONTACT_URL = "https://altana.network/ecosystem#contact";
/** A markdown link to the contact flow, with the given words. */
export const contactLink = (words) => `[${words}](${CONTACT_URL})`;
export const MARKER_NAME = "altana-ecosystem-check";

const STATUS_LABELS = { pass: "Passed", fail: "Failed", error: "Could not check", skipped: "Not checked" };

/**
 * @param {"pass" | "fail" | "error" | "limit"} result
 * @param {string[]} slugs
 */
export function buildMarker(result, slugs) {
  const safe = slugs.map((s) => String(s).toLowerCase().replace(/[^a-z0-9-]/g, "").replace(/-+/g, "-")).filter(Boolean);
  return `<!-- ${MARKER_NAME} result=${result} slug=${safe.join(",") || "unknown"} -->`;
}

/**
 * Reads the marker on the first line of a comment, or null.
 * @param {unknown} body
 * @returns {{ result: string, slugs: string[] } | null}
 */
export function parseMarker(body) {
  const match = /^<!-- altana-ecosystem-check result=([a-z]+) slug=([a-z0-9,-]*) -->/.exec(String(body ?? "").trimStart());
  return match ? { result: match[1], slugs: match[2].split(",").filter(Boolean) } : null;
}

/** @param {Problem} problem */
const problemLine = (problem) => `${problem.message} ${problem.fix}`.trim();

/** @param {EntryResult} result */
function domainLabel(result) {
  const method = result.domain?.method;
  return method && METHOD_LABELS[method] ? `Website domain (${METHOD_LABELS[method]})` : "Website domain";
}

/**
 * The table rows, fixes, errors and details of one entry.
 * @param {EntryResult} result
 */
function entrySections(result) {
  const rows = [];
  const fixes = [];
  const errors = [];
  const details = [];

  rows.push(["Format", result.format.length ? "Failed" : "Passed"]);
  fixes.push(...result.format.map(problemLine));
  for (const { choice, text } of result.otherChoices ?? []) {
    const what = choice === "who" ? "who they are" : "what their agents do";
    details.push(`Reviewers: this team picked Other for ${what} and wrote ${code(text)}. Decide whether it fits an existing choice or needs a new one.`);
  }

  if (result.vouchedBy) {
    const vouched = `Skipped, vouched by ${code(result.vouchedBy)}`;
    rows.push(["Website domain", vouched], ["Altana use", vouched]);
    details.push(`Vouched by ${code(result.vouchedBy)}, so the website domain and Altana use checks are skipped.`);
    return { rows, fixes, errors, details };
  }

  const domain = result.domain;
  if (domain) {
    const label = domainLabel(result);
    rows.push([label, STATUS_LABELS[domain.status]]);
    if (domain.status === "fail") fixes.push(`${label}: ${domain.message} ${domain.fix ?? ""}`.trim());
    if (domain.status === "error") errors.push(`${label}: ${domain.message}`);
    if (domain.status === "pass") details.push(`${label}: ${domain.message}`);
    if (domain.method === "github-org" && domain.status === "pass") {
      details.push("Reviewers: GitHub shows only that the organization verified a domain, so open its page and check that the verified domain is this website.");
    }
  }

  for (const proof of result.proofs) {
    const label = `Altana use: ${proof.label.charAt(0).toLowerCase()}${proof.label.slice(1)}`;
    rows.push([label, STATUS_LABELS[proof.status]]);
    if (proof.status === "fail") fixes.push(`${proof.label}: ${proof.message} ${proof.fix ?? ""}`.trim());
    if (proof.status === "error") errors.push(`${proof.label}: ${proof.message}`);
    if (proof.status === "pass") details.push(`${proof.label}: ${proof.message}`);
  }
  if (result.proofs.length === 0) rows.push(["Altana use", "Not checked"]);

  const allCheckable = result.proofs.length > 0 && result.proofs.every((p) => p.status !== "skipped");
  rows.push(["Chains and status", result.consistency.length ? "Failed" : allCheckable ? "Passed" : "Not checked"]);
  fixes.push(...result.consistency.map(problemLine));

  return { rows, fixes, errors, details };
}

/**
 * Renders the report.
 * @param {object} input
 * @param {EntryResult[]} input.results
 * @param {"pass" | "fail" | "error"} input.outcome
 * @param {Problem[] | null} [input.fileProblems]  Problems with the pull request's files, or null in local mode.
 * @param {{ number: number, closed: boolean } | null} [input.attempt]  The attempt this run used, null when attempts do not apply.
 * @param {"pr" | "local"} [input.mode]
 * @returns {string}
 */
export function renderReport({ results, outcome, fileProblems = null, attempt = null, mode = "pr" }) {
  const slugs = results.map((r) => r.slug);
  const lines = [];
  if (mode === "pr") lines.push(buildMarker(outcome, slugs));

  const title = { pass: "Listing check passed", fail: "Listing check failed", error: "Listing check could not finish" }[outcome];
  lines.push(`## ${title}`, "");

  const names = slugs.map((s) => code(s)).join(", ") || "this pull request";
  if (outcome === "pass") {
    lines.push(results.length === 1 && results[0].vouchedBy ? `${names} is vouched for by the Altana team.` : `${names} passed every check.`);
  } else if (outcome === "fail") {
    lines.push(`Here is what to fix for ${names}.`);
  } else {
    lines.push("A check could not reach a service it needs, so this result is not final.");
  }
  lines.push("");

  const multiple = results.length > 1;
  const rows = [];
  const fixGroups = [];
  const errors = [];
  const details = [];

  if (fileProblems) {
    rows.push(["Pull request files", fileProblems.length ? "Failed" : "Passed"]);
    if (fileProblems.length) fixGroups.push({ heading: "Pull request files", items: fileProblems.map(problemLine) });
  }
  for (const result of results) {
    const s = entrySections(result);
    const prefix = multiple ? `${code(result.slug)}: ` : "";
    rows.push(...s.rows.map(([check, status]) => [`${prefix}${check}`, status]));
    if (s.fixes.length) fixGroups.push({ heading: multiple ? code(result.slug) : null, items: s.fixes });
    errors.push(...s.errors.map((e) => `${prefix}${e}`));
    details.push(...s.details.map((d) => `${prefix}${d}`));
  }

  lines.push("| Check | Result |", "| --- | --- |", ...rows.map(([check, status]) => `| ${check.replace(/\|/g, "\\|")} | ${status} |`), "");

  if (fixGroups.length) {
    lines.push("### What to fix", "");
    for (const group of fixGroups) {
      if (group.heading && fixGroups.length > 1) lines.push(`**${group.heading}**`, "");
      group.items.forEach((item, i) => lines.push(`${i + 1}. ${item}`));
      lines.push("");
    }
  }
  if (errors.length) {
    lines.push("### Could not check", "", ...errors.map((e) => `- ${e}`), "");
  }
  if (details.length && outcome !== "fail") {
    lines.push("### Details", "", ...details.map((d) => `- ${d}`), "");
  }

  if (mode === "local") {
    lines.push(`Checked locally. On a pull request, a failed check uses one of ${MAX_ATTEMPTS} attempts.`);
  } else if (outcome === "pass") {
    lines.push("The Altana team will now review the listing.");
  } else if (outcome === "error") {
    lines.push("This run does not count as an attempt. Push a new commit to run the checks again, or wait a few minutes first if a service is down.");
  } else if (attempt?.closed) {
    lines.push(`This was attempt ${attempt.number} of ${MAX_ATTEMPTS}, so this pull request is now closed. If you think a check got it wrong, ${contactLink("contact the Altana team")}.`);
  } else if (attempt) {
    lines.push(`This was attempt ${attempt.number} of ${MAX_ATTEMPTS}. Push a fix to this branch and the checks run again.`);
  } else {
    lines.push("Push a fix to this branch and the checks run again.");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * The comment on a pull request opened after all attempts are used.
 * @param {{ author: string, slugs: string[] }} input
 */
export function renderLimitComment({ author, slugs }) {
  return [
    buildMarker("limit", slugs),
    "## Listing check: no attempts left",
    "",
    `${code(author)} has used all ${MAX_ATTEMPTS} attempts, so this pull request is closed. ${contactLink("Contact the Altana team")} and they will help you get listed.`,
    "",
  ].join("\n");
}
