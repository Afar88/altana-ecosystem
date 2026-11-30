import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBuzzNotifier, plainName } from "../scripts/lib/buzz.mjs";

const HOOK = "https://community.buzz.example/hooks/0b9c3a52-7f1e-4d2a-9c61-5e8f2d4b7a10";

function recordingFetch(status = 202) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ run_id: "r1" }), { status });
  };
  return { calls, fetch };
}

describe("plainName", () => {
  it("keeps a normal name", () => {
    assert.equal(plainName("Lumen Labs"), "Lumen Labs");
  });

  it("drops mentions, markup and line breaks", () => {
    assert.equal(plainName("@Robin <b>Lumen</b>\nLabs‮"), "Robin bLumen/b Labs");
  });

  it("caps the length", () => {
    assert.equal(plainName("x".repeat(80)).length, 48);
  });
});

describe("createBuzzNotifier", () => {
  it("is off without a URL or a secret", () => {
    assert.equal(createBuzzNotifier({ url: HOOK }), null);
    assert.equal(createBuzzNotifier({ secret: "s" }), null);
    assert.equal(createBuzzNotifier({}), null);
  });

  it("only sends the secret to a Buzz webhook over https", () => {
    for (const url of [
      "http://community.buzz.example/hooks/0b9c3a52-7f1e-4d2a-9c61-5e8f2d4b7a10",
      "https://community.buzz.example/api/0b9c3a52-7f1e-4d2a-9c61-5e8f2d4b7a10",
      `${HOOK}?secret=abc`,
      "https://user:pass@community.buzz.example/hooks/0b9c3a52-7f1e-4d2a-9c61-5e8f2d4b7a10",
    ]) {
      assert.throws(() => createBuzzNotifier({ url, secret: "s" }), /BUZZ_WEBHOOK_URL/, url);
    }
  });

  it("posts the team and link with the secret in a header", async () => {
    const { calls, fetch } = recordingFetch();
    const notify = createBuzzNotifier({ url: HOOK, secret: "topsecret", fetch });
    await notify({ team: "@Lumen Labs", url: "https://github.com/altananetwork/altana-ecosystem/pull/7" });
    assert.equal(calls.length, 1);
    const [{ url, init }] = calls;
    assert.equal(url, HOOK);
    assert.equal(init.method, "POST");
    assert.equal(init.headers["x-webhook-secret"], "topsecret");
    assert.ok(!url.includes("topsecret"), "the secret never goes in the URL");
    assert.deepEqual(JSON.parse(init.body), { team: "Lumen Labs", url: "https://github.com/altananetwork/altana-ecosystem/pull/7" });
  });

  it("throws when Buzz refuses", async () => {
    const { fetch } = recordingFetch(404);
    const notify = createBuzzNotifier({ url: HOOK, secret: "wrong", fetch });
    await assert.rejects(notify({ team: "Lumen Labs", url: "https://github.com/x/y/pull/1" }), /Buzz answered 404/);
  });
});
