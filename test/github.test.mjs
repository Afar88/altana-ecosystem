import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GitHubError, createGitHub, nextLink } from "../scripts/lib/github.mjs";
import { fakeFetch, respond } from "./helpers.mjs";

const API = "https://api.github.com/repos/altananetwork/altana-ecosystem";
const client = (routes) => {
  const fetch = fakeFetch(routes);
  return { gh: createGitHub({ token: "t0ken", repo: "altananetwork/altana-ecosystem", fetch }), fetch };
};

describe("GitHub client", () => {
  it("reads the next page from a Link header", () => {
    assert.equal(nextLink('<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=5>; rel="last"'), "https://api.github.com/x?page=2");
    assert.equal(nextLink('<https://api.github.com/x?page=1>; rel="prev"'), null);
    assert.equal(nextLink(null), null);
  });

  it("follows pages and sends the token", async () => {
    const page2 = `${API}/pulls?state=all&per_page=100&page=2`;
    const { gh, fetch } = client([
      [page2, [{ number: 1 }]],
      [`${API}/pulls?state=all&per_page=100`, respond([{ number: 3 }, { number: 2 }], { headers: { link: `<${page2}>; rel="next"` } })],
    ]);
    assert.deepEqual((await gh.listPulls()).map((p) => p.number), [3, 2, 1]);
    assert.equal(fetch.calls[0].init.headers.authorization, "Bearer t0ken");
  });

  it("never sends the token to another host", async () => {
    const { gh } = client([[`${API}/pulls`, respond([], { headers: { link: '<https://evil.example/steal>; rel="next"' } })]]);
    await assert.rejects(gh.listPulls(), /Refusing to send the token/);
  });

  it("reads a file as raw text at a commit, and null when it does not exist", async () => {
    const { gh, fetch } = client([
      [`${API}/contents/entries/lumen-labs.json?ref=abc`, respond('{"slug":"lumen-labs"}')],
      [`${API}/contents/logos/lumen-labs.svg?ref=abc`, respond("Not Found", { status: 404 })],
    ]);
    assert.deepEqual(await gh.getFileText("entries/lumen-labs.json", "abc", 1000), { text: '{"slug":"lumen-labs"}', bytes: 21, truncated: false });
    assert.equal(await gh.getFileText("logos/lumen-labs.svg", "abc", 1000), null);
    assert.equal(fetch.calls[0].init.headers.accept, "application/vnd.github.raw+json");
  });

  it("caps how much of a file it reads", async () => {
    const { gh } = client([[`${API}/contents/logos/big.svg?ref=abc`, respond("x".repeat(5000), { headers: { "content-length": "5000" } })]]);
    const file = await gh.getFileText("logos/big.svg", "abc", 1000);
    assert.equal(file.truncated, true);
    assert.equal(file.text.length, 1000);
    assert.equal(file.bytes, 5000);
  });

  it("creates a label only when it is missing", async () => {
    const { gh, fetch } = client([
      [(url, init) => url === `${API}/labels` && init.method === "POST", respond({}, { status: 201 })],
      [`${API}/labels/ready-for-review`, respond({}, { status: 404 })],
      [`${API}/labels/changes-needed`, respond({ name: "changes-needed" })],
    ]);
    await gh.ensureLabel({ name: "ready-for-review", color: "0e8a16", description: "d" });
    await gh.ensureLabel({ name: "changes-needed", color: "d93f0b", description: "d" });
    const posts = fetch.calls.filter((c) => c.init.method === "POST");
    assert.equal(posts.length, 1);
    assert.equal(JSON.parse(posts[0].init.body).name, "ready-for-review");
  });

  it("ignores removing a label the pull request does not have", async () => {
    const { gh } = client([[`${API}/issues/7/labels/changes-needed`, respond({}, { status: 404 })]]);
    await gh.removeLabel(7, "changes-needed");
  });

  it("throws on other API errors", async () => {
    const { gh } = client([[`${API}/pulls/7`, respond({ message: "Bad credentials" }, { status: 401 })]]);
    await assert.rejects(gh.getPull(7), GitHubError);
  });
});
