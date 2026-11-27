/**
 * Proves that a team controls its website's domain, in one of three ways:
 *
 *   dns         a TXT record at `_altana-ecosystem.<host>`
 *   file        a file at `https://<host>/.well-known/altana-ecosystem.txt`
 *   github-org  a verified GitHub organization whose website is the host,
 *               with the person opening the pull request as a public member
 *
 * Each holds the value `altana-ecosystem=<github username>`. The host is the
 * website's hostname without a leading `www.`.
 *
 * Every check returns pass, fail (with a fix) or error (a service could not
 * be reached). Fetch is injected so tests never touch the network.
 *
 * Nothing a website sends back is ever repeated in a result: the runner
 * fetches a URL the pull request chose, so a result says only whether the
 * expected line was there.
 */
import { code, equalsIgnoreCase } from "./util.mjs";
import { isPublicHostname, parseHttpsUrl } from "./validate.mjs";

export const RECORD_PREFIX = "_altana-ecosystem";
export const VALUE_PREFIX = "altana-ecosystem=";
export const WELL_KNOWN_PATH = "/.well-known/altana-ecosystem.txt";
export const DOH_URL = "https://cloudflare-dns.com/dns-query";
export const GITHUB_API = "https://api.github.com";
export const TIMEOUT_MS = 10_000;
export const FILE_MAX_BYTES = 4096;
export const MAX_REDIRECTS = 5;

export const METHOD_LABELS = Object.freeze({
  dns: "DNS record",
  file: "file on the website",
  "github-org": "GitHub organization",
});

/**
 * @typedef {object} DomainResult
 * @property {"pass" | "fail" | "error" | "skipped"} status
 * @property {string} [method]
 * @property {string} [host]
 * @property {string} message
 * @property {string} [fix]
 */

/**
 * The host a website proves: its hostname, lowercase, without `www.`.
 * @param {unknown} website
 * @returns {string | null}
 */
export function domainHost(website) {
  const url = parseHttpsUrl(website);
  return url ? url.hostname.replace(/^www\./, "") : null;
}

/** @param {string} login */
export function expectedValue(login) {
  return `${VALUE_PREFIX}${login}`;
}

/**
 * Whether a line is the expected value. The username ignores case.
 * @param {string} line
 * @param {string} login
 */
export function isExpectedValue(line, login) {
  return equalsIgnoreCase(line.trim(), expectedValue(login));
}

/**
 * Joins the strings of one TXT record as DNS over HTTPS returns it:
 * `"part one" "part two"` becomes `part onepart two`.
 * @param {string} data
 */
export function txtRecordText(data) {
  const parts = [...String(data).matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) =>
    m[1].replace(/\\(\d{3}|.)/g, (_, esc) => (esc.length === 3 ? String.fromCharCode(Number(esc)) : esc)),
  );
  return parts.length ? parts.join("") : String(data);
}

/**
 * The TXT records in a DNS over HTTPS JSON answer.
 * @param {any} json
 * @returns {string[]}
 */
export function parseDohTxt(json) {
  const answers = Array.isArray(json?.Answer) ? json.Answer : [];
  return answers.filter((a) => a && a.type === 16 && typeof a.data === "string").map((a) => txtRecordText(a.data));
}

const describeError = (err) => {
  const reason = err?.cause?.code ?? err?.code ?? err?.name ?? "unknown error";
  return String(reason);
};

/**
 * @param {{ host: string, login: string, fetch?: typeof fetch, timeoutMs?: number }} input
 * @returns {Promise<DomainResult>}
 */
export async function checkDns({ host, login, fetch = globalThis.fetch, timeoutMs = TIMEOUT_MS }) {
  const name = `${RECORD_PREFIX}.${host}`;
  const expected = expectedValue(login);
  const base = { method: "dns", host };
  const missing = {
    ...base,
    status: "fail",
    message: `There is no TXT record at ${code(name)}.`,
    fix: `Add a TXT record at ${code(name)} with the value ${code(expected)}. A new record can take a few minutes to show.`,
  };
  const unreachable = (why) => ({ ...base, status: "error", message: `Could not look up ${code(name)}: ${why}.` });

  let json;
  try {
    const url = `${DOH_URL}?name=${encodeURIComponent(name)}&type=TXT`;
    const res = await fetch(url, { headers: { accept: "application/dns-json" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return unreachable(`the DNS service answered ${res.status}`);
    json = await res.json();
  } catch (err) {
    return unreachable(describeError(err));
  }

  if (json?.Status === 3) return missing; // NXDOMAIN: the name does not exist.
  if (json?.Status !== 0) return unreachable(`the DNS lookup failed with code ${code(json?.Status)}`);

  const records = parseDohTxt(json);
  if (records.some((record) => isExpectedValue(record, login))) {
    return { ...base, status: "pass", message: `Found ${code(expected)} at ${code(name)}.` };
  }
  const ours = records.filter((record) => record.trim().toLowerCase().startsWith(VALUE_PREFIX));
  if (ours.length) {
    return {
      ...base,
      status: "fail",
      message: `The TXT record at ${code(name)} says ${code(ours[0])}.`,
      fix: `Change it to ${code(expected)}, with the GitHub username that opens the pull request.`,
    };
  }
  return missing;
}

/**
 * Reads at most `maxBytes` of a response body.
 * @param {Response} res
 * @param {number} maxBytes
 */
async function readLimited(res, maxBytes) {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, maxBytes));
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * @param {{ host: string, login: string, fetch?: typeof fetch, timeoutMs?: number, maxBytes?: number }} input
 * @returns {Promise<DomainResult>}
 */
export async function checkFile({ host, login, fetch = globalThis.fetch, timeoutMs = TIMEOUT_MS, maxBytes = FILE_MAX_BYTES }) {
  const expected = expectedValue(login);
  const base = { method: "file", host };
  const start = new URL(`https://${host}${WELL_KNOWN_PATH}`);
  const allowed = new Set([host, `www.${host}`]);
  const signal = AbortSignal.timeout(timeoutMs);
  const fileFix = `Put ${code(expected)} on a line of its own in ${code(start.href)}.`;

  let url = start;
  for (let hop = 0; ; hop++) {
    let res;
    try {
      res = await fetch(url, { redirect: "manual", signal, headers: { accept: "text/plain", "user-agent": "altana-ecosystem-check" } });
    } catch (err) {
      return { ...base, status: "error", message: `Could not reach ${code(url.origin)}: ${describeError(err)}.` };
    }

    if (REDIRECTS.has(res.status)) {
      res.body?.cancel().catch(() => {});
      const location = res.headers.get("location");
      let next = null;
      try {
        next = location ? new URL(location, url) : null;
      } catch {
        next = null;
      }
      if (!next || hop >= MAX_REDIRECTS) {
        return { ...base, status: "fail", message: `${code(start.href)} redirects too many times.`, fix: `Serve the file at ${code(start.href)} directly.` };
      }
      if (next.protocol !== "https:" || !allowed.has(next.hostname) || (next.port && next.port !== "443")) {
        return {
          ...base,
          status: "fail",
          message: `${code(url.href)} redirects to ${code(next.origin)}.`,
          fix: `Serve the file over https from ${code(host)} or ${code(`www.${host}`)}, with no redirect to another site.`,
        };
      }
      url = next;
      continue;
    }

    if (res.status >= 500) {
      res.body?.cancel().catch(() => {});
      return { ...base, status: "error", message: `${code(url.origin)} answered ${res.status}.` };
    }
    if (res.status === 404 || res.status === 410) {
      res.body?.cancel().catch(() => {});
      return { ...base, status: "fail", message: `There is no file at ${code(start.href)}.`, fix: fileFix };
    }
    if (!res.ok) {
      res.body?.cancel().catch(() => {});
      return {
        ...base,
        status: "fail",
        message: `${code(url.href)} answered ${res.status}.`,
        fix: "Make the file public, so anyone can open it without a login or a bot check.",
      };
    }

    let text;
    try {
      text = await readLimited(res, maxBytes);
    } catch (err) {
      return { ...base, status: "error", message: `Could not read ${code(url.href)}: ${describeError(err)}.` };
    }
    if (text.split(/\r?\n/).some((line) => isExpectedValue(line, login))) {
      return { ...base, status: "pass", message: `Found ${code(expected)} in ${code(start.href)}.` };
    }
    return { ...base, status: "fail", message: `${code(start.href)} does not have the line ${code(expected)}.`, fix: fileFix };
  }
}

/**
 * The hostname of a GitHub organization's website field, without `www.`.
 * The field is free text, so `example.com` and `http://www.example.com/` both
 * read as `example.com`.
 * @param {unknown} blog
 * @returns {string | null}
 */
export function blogHost(blog) {
  if (typeof blog !== "string" || blog.trim() === "") return null;
  let text = blog.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  try {
    return new URL(text).hostname.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/**
 * Proves the domain through a verified GitHub organization.
 *
 * GitHub only says that an organization verified some domain, not which one,
 * and the website field is free text. So this proves a verified organization
 * that names the host and has the author as a public member. Reviewers should
 * still open the organization page and check the verified domain listed there.
 *
 * @param {{ host: string, login: string, org: string, fetch?: typeof fetch, token?: string, timeoutMs?: number }} input
 * @returns {Promise<DomainResult>}
 */
export async function checkGithubOrg({ host, login, org, fetch = globalThis.fetch, token, timeoutMs = TIMEOUT_MS }) {
  const base = { method: "github-org", host };
  const headers = {
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "altana-ecosystem-check",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const get = (path) => fetch(`${GITHUB_API}${path}`, { headers, signal: AbortSignal.timeout(timeoutMs) });
  const unreachable = (why) => ({ ...base, status: "error", message: `Could not reach the GitHub API: ${why}.` });

  let data;
  try {
    const res = await get(`/orgs/${encodeURIComponent(org)}`);
    if (res.status === 404) {
      return { ...base, status: "fail", message: `There is no GitHub organization named ${code(org)}.`, fix: "Check the name in verification.githubOrg." };
    }
    if (!res.ok) return unreachable(`it answered ${res.status}`);
    data = await res.json();
  } catch (err) {
    return unreachable(describeError(err));
  }

  if (data?.is_verified !== true) {
    return {
      ...base,
      status: "fail",
      message: `The GitHub organization ${code(org)} has no verified domain.`,
      fix: `Verify ${code(host)} for the organization on GitHub, or use ${code("dns")} or ${code("file")} instead.`,
    };
  }
  const named = blogHost(data.blog);
  if (named !== host) {
    return {
      ...base,
      status: "fail",
      message: `The website on the ${code(org)} GitHub profile is ${code(data.blog || "empty")}, not ${code(host)}.`,
      fix: `Set the organization's website to ${code(`https://${host}`)} in its GitHub profile.`,
    };
  }

  try {
    const res = await get(`/orgs/${encodeURIComponent(org)}/public_members/${encodeURIComponent(login)}`);
    if (res.status === 404) {
      return {
        ...base,
        status: "fail",
        message: `${code(login)} is not a public member of ${code(org)}.`,
        fix: `Make your membership public at ${code(`https://github.com/orgs/${org}/people`)}.`,
      };
    }
    if (res.status !== 204) return unreachable(`it answered ${res.status}`);
  } catch (err) {
    return unreachable(describeError(err));
  }

  return {
    ...base,
    status: "pass",
    message: `${code(org)} is a verified GitHub organization with the website ${code(host)}, and ${code(login)} is a public member.`,
  };
}

/**
 * Runs the domain check the entry asks for.
 * @param {{ entry: any, login: string, fetch?: typeof fetch, token?: string, timeoutMs?: number }} input
 * @returns {Promise<DomainResult>}
 */
export async function checkDomain({ entry, login, fetch = globalThis.fetch, token, timeoutMs = TIMEOUT_MS }) {
  const method = entry?.verification?.domain;
  const host = domainHost(entry?.website);
  if (!host || !isPublicHostname(host)) {
    return { status: "fail", method, message: "The website has no public domain name to check.", fix: `Set website to your site's address, like ${code("https://example.com")}.` };
  }
  if (method === "dns") return checkDns({ host, login, fetch, timeoutMs });
  if (method === "file") return checkFile({ host, login, fetch, timeoutMs });
  if (method === "github-org") return checkGithubOrg({ host, login, org: entry.verification.githubOrg, fetch, token, timeoutMs });
  return { status: "fail", method, host, message: `${code(method)} is not a way to prove your domain.`, fix: `Set verification.domain to ${code("dns")}, ${code("file")} or ${code("github-org")}.` };
}
