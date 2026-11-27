/**
 * Tells the Altana team in Buzz that a listing is ready for review, by calling
 * a Buzz workflow's webhook trigger (POST /hooks/<workflow id>, with the
 * secret in the X-Webhook-Secret header).
 *
 * The workflow's own stored text holds the mentions. This only sends the
 * team's name and the pull request link, which Buzz drops into that text.
 * Substituted text never directs an agent, but an @name in it that matches a
 * channel member would still notify that person. The name comes from the pull
 * request, so it is cleaned here and can never carry an @.
 */

const HOOK_PATH = /^\/hooks\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The team's name as plain words: no @, no angle brackets, no line breaks or
 * control characters, at most 48 characters.
 * @param {unknown} name
 */
export function plainName(name) {
  return String(name ?? "")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/[@<>`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48);
}

/**
 * A function that sends one Buzz message, or null when Buzz is not set up.
 * Throws at once when the URL is not a Buzz webhook over https, so the secret
 * never goes anywhere else.
 *
 * @param {{ url?: string, secret?: string, fetch?: typeof fetch, timeoutMs?: number }} options
 * @returns {null | ((input: { team: string, url: string }) => Promise<void>)}
 */
export function createBuzzNotifier({ url, secret, fetch = globalThis.fetch, timeoutMs = 10_000 }) {
  if (!url || !secret) return null;
  const target = new URL(url);
  if (target.protocol !== "https:" || !HOOK_PATH.test(target.pathname) || target.search || target.username || target.password) {
    throw new Error("BUZZ_WEBHOOK_URL must look like https://<community host>/hooks/<workflow id>");
  }
  return async ({ team, url: pullUrl }) => {
    const res = await fetch(target.href, {
      method: "POST",
      headers: { "content-type": "application/json", "x-webhook-secret": secret, "user-agent": "altana-ecosystem-check" },
      body: JSON.stringify({ team: plainName(team), url: pullUrl }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    // Buzz answers 202 and runs the workflow on its own. A wrong secret or
    // workflow id gets a plain 404, by design.
    if (!res.ok) throw new Error(`Buzz answered ${res.status} for ${target.host}`);
  };
}
