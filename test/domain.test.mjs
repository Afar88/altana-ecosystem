import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  blogHost,
  checkDns,
  checkDomain,
  checkFile,
  checkGithubOrg,
  domainHost,
  expectedValue,
  parseDohTxt,
  txtRecordText,
} from "../scripts/lib/domain.mjs";
import { assertCopy, fakeFetch, networkError, respond } from "./helpers.mjs";

const DOH = "https://cloudflare-dns.com/dns-query";
const WELL_KNOWN = "https://lumen.example/.well-known/altana-ecosystem.txt";
const copyOk = (result) => assertCopy(`${result.message} ${result.fix ?? ""}`);

const doh = (answers, status = 0) => ({ Status: status, Answer: answers.map((data) => ({ name: "_altana-ecosystem.lumen.example", type: 16, TTL: 300, data })) });

describe("host and expected value", () => {
  it("takes the hostname without www", () => {
    assert.equal(domainHost("https://www.Lumen.example/path?q=1"), "lumen.example");
    assert.equal(domainHost("https://app.lumen.example"), "app.lumen.example");
    assert.equal(domainHost("http://lumen.example"), null);
  });
  it("builds the expected value", () => {
    assert.equal(expectedValue("lumen-dev"), "altana-ecosystem=lumen-dev");
  });
});

describe("DNS over HTTPS parsing", () => {
  it("strips quotes and joins split strings", () => {
    assert.equal(txtRecordText('"altana-ecosystem=lumen-dev"'), "altana-ecosystem=lumen-dev");
    assert.equal(txtRecordText('"altana-ecosystem=" "lumen-dev"'), "altana-ecosystem=lumen-dev");
    assert.equal(txtRecordText('"say \\"hi\\""'), 'say "hi"');
    assert.equal(txtRecordText("unquoted"), "unquoted");
  });
  it("keeps only TXT answers", () => {
    const json = {
      Status: 0,
      Answer: [
        { type: 5, data: "alias.lumen.example." },
        { type: 16, data: '"v=spf1 -all"' },
        { type: 16, data: '"altana-ecosystem=lumen-dev"' },
      ],
    };
    assert.deepEqual(parseDohTxt(json), ["v=spf1 -all", "altana-ecosystem=lumen-dev"]);
    assert.deepEqual(parseDohTxt({ Status: 3 }), []);
  });
});

describe("dns method", () => {
  it("passes when the record is there, ignoring username case", async () => {
    const fetch = fakeFetch([[DOH, doh(['"other=1"', '"altana-ecosystem=Lumen-Dev"'])]]);
    const result = await checkDns({ host: "lumen.example", login: "lumen-dev", fetch });
    assert.equal(result.status, "pass");
    const call = fetch.calls[0];
    assert.equal(call.url, `${DOH}?name=_altana-ecosystem.lumen.example&type=TXT`);
    assert.equal(call.init.headers.accept, "application/dns-json");
    copyOk(result);
  });
  it("passes when the record is split in two strings", async () => {
    const fetch = fakeFetch([[DOH, doh(['"altana-ecosystem=" "lumen-dev"'])]]);
    assert.equal((await checkDns({ host: "lumen.example", login: "lumen-dev", fetch })).status, "pass");
  });
  it("fails with the record to add when there is none", async () => {
    for (const answer of [doh([]), { Status: 3 }]) {
      const result = await checkDns({ host: "lumen.example", login: "lumen-dev", fetch: fakeFetch([[DOH, answer]]) });
      assert.equal(result.status, "fail");
      assert.match(result.fix, /`_altana-ecosystem\.lumen\.example` with the value `altana-ecosystem=lumen-dev`/);
      copyOk(result);
    }
  });
  it("fails when the record names someone else", async () => {
    const result = await checkDns({ host: "lumen.example", login: "lumen-dev", fetch: fakeFetch([[DOH, doh(['"altana-ecosystem=someone"'])]]) });
    assert.equal(result.status, "fail");
    assert.match(result.message, /altana-ecosystem=someone/);
    assert.match(result.fix, /altana-ecosystem=lumen-dev/);
    copyOk(result);
  });
  it("is an error when the DNS service fails", async () => {
    for (const answer of [networkError(), respond("busy", { status: 503 }), { Status: 2 }]) {
      const result = await checkDns({ host: "lumen.example", login: "lumen-dev", fetch: fakeFetch([[DOH, answer]]) });
      assert.equal(result.status, "error", JSON.stringify(result));
      copyOk(result);
    }
  });
});

describe("file method", () => {
  it("passes when a line matches", async () => {
    const fetch = fakeFetch([[WELL_KNOWN, respond("# Altana\r\n  altana-ecosystem=LUMEN-DEV  \nother\n")]]);
    const result = await checkFile({ host: "lumen.example", login: "lumen-dev", fetch });
    assert.equal(result.status, "pass");
    assert.equal(fetch.calls[0].init.redirect, "manual");
    copyOk(result);
  });
  it("fails when the file is missing", async () => {
    const result = await checkFile({ host: "lumen.example", login: "lumen-dev", fetch: fakeFetch([[WELL_KNOWN, respond("nope", { status: 404 })]]) });
    assert.equal(result.status, "fail");
    assert.match(result.fix, /altana-ecosystem=lumen-dev/);
    copyOk(result);
  });
  it("fails without repeating what the site sent", async () => {
    const result = await checkFile({ host: "lumen.example", login: "lumen-dev", fetch: fakeFetch([[WELL_KNOWN, respond("secret internal page")]]) });
    assert.equal(result.status, "fail");
    assert.doesNotMatch(`${result.message} ${result.fix}`, /secret/);
    copyOk(result);
  });
  it("fails when the file is not public", async () => {
    const result = await checkFile({ host: "lumen.example", login: "lumen-dev", fetch: fakeFetch([[WELL_KNOWN, respond("", { status: 403 })]]) });
    assert.equal(result.status, "fail");
    copyOk(result);
  });
  it("follows redirects to the www host", async () => {
    const www = "https://www.lumen.example/.well-known/altana-ecosystem.txt";
    const fetch = fakeFetch([
      [WELL_KNOWN, respond(null, { status: 301, headers: { location: www } })],
      [www, respond("altana-ecosystem=lumen-dev")],
    ]);
    assert.equal((await checkFile({ host: "lumen.example", login: "lumen-dev", fetch })).status, "pass");
  });
  it("does not follow redirects to another host or to http", async () => {
    for (const location of ["https://evil.example/a.txt", "http://lumen.example/.well-known/altana-ecosystem.txt", "https://lumen.example.evil.example/x"]) {
      const fetch = fakeFetch([[WELL_KNOWN, respond(null, { status: 302, headers: { location } })]]);
      const result = await checkFile({ host: "lumen.example", login: "lumen-dev", fetch });
      assert.equal(result.status, "fail", location);
      assert.equal(fetch.calls.length, 1);
      copyOk(result);
    }
  });
  it("stops after too many redirects", async () => {
    const fetch = fakeFetch([[WELL_KNOWN, () => respond(null, { status: 302, headers: { location: WELL_KNOWN } })]]);
    const result = await checkFile({ host: "lumen.example", login: "lumen-dev", fetch });
    assert.equal(result.status, "fail");
    assert.ok(fetch.calls.length <= 6);
  });
  it("reads at most 4 KB", async () => {
    const body = `${"x".repeat(5000)}\naltana-ecosystem=lumen-dev\n`;
    const result = await checkFile({ host: "lumen.example", login: "lumen-dev", fetch: fakeFetch([[WELL_KNOWN, respond(body)]]) });
    assert.equal(result.status, "fail");
  });
  it("is an error when the site can not be reached or times out", async () => {
    const timeout = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    for (const answer of [networkError("ENOTFOUND"), timeout, respond("down", { status: 502 })]) {
      const result = await checkFile({ host: "lumen.example", login: "lumen-dev", fetch: fakeFetch([[WELL_KNOWN, answer]]) });
      assert.equal(result.status, "error");
      copyOk(result);
    }
  });
});

describe("github-org method", () => {
  const ORG = "https://api.github.com/orgs/lumen";
  const MEMBER = "https://api.github.com/orgs/lumen/public_members/lumen-dev";
  const org = (fields) => ({ login: "lumen", is_verified: true, blog: "https://www.lumen.example/", ...fields });
  const check = (routes) => checkGithubOrg({ host: "lumen.example", login: "lumen-dev", org: "lumen", token: "t0ken", fetch: fakeFetch(routes) });

  it("passes for a verified org with the website and a public member", async () => {
    const fetch = fakeFetch([[MEMBER, respond(null, { status: 204 })], [ORG, org()]]);
    const result = await checkGithubOrg({ host: "lumen.example", login: "lumen-dev", org: "lumen", token: "t0ken", fetch });
    assert.equal(result.status, "pass");
    assert.equal(fetch.calls[0].init.headers.authorization, "Bearer t0ken");
    copyOk(result);
  });
  it("reads the website field however it is written", () => {
    assert.equal(blogHost("lumen.example"), "lumen.example");
    assert.equal(blogHost("http://www.lumen.example/about"), "lumen.example");
    assert.equal(blogHost(""), null);
    assert.equal(blogHost(null), null);
  });
  it("fails for an org that does not exist", async () => {
    const result = await check([[ORG, respond({ message: "Not Found" }, { status: 404 })]]);
    assert.equal(result.status, "fail");
    copyOk(result);
  });
  it("fails for an org with no verified domain", async () => {
    const result = await check([[ORG, org({ is_verified: false })]]);
    assert.equal(result.status, "fail");
    assert.match(result.message, /no verified domain/);
    copyOk(result);
  });
  it("fails when the org website is another host", async () => {
    for (const blog of ["https://other.example", "", null]) {
      const result = await check([[ORG, org({ blog })]]);
      assert.equal(result.status, "fail");
      copyOk(result);
    }
  });
  it("fails when the author is not a public member", async () => {
    const result = await check([[MEMBER, respond(null, { status: 404 })], [ORG, org()]]);
    assert.equal(result.status, "fail");
    assert.match(result.fix, /github\.com\/orgs\/lumen\/people/);
    copyOk(result);
  });
  it("is an error when GitHub can not answer", async () => {
    for (const routes of [[[ORG, respond("", { status: 503 })]], [[ORG, networkError()]], [[MEMBER, respond("", { status: 403 })], [ORG, org()]]]) {
      const result = await check(routes);
      assert.equal(result.status, "error");
      copyOk(result);
    }
  });
});

describe("checkDomain", () => {
  it("runs the method the entry names", async () => {
    const fetch = fakeFetch([[DOH, doh(['"altana-ecosystem=lumen-dev"'])]]);
    const result = await checkDomain({ entry: { website: "https://www.lumen.example", verification: { domain: "dns" } }, login: "lumen-dev", fetch });
    assert.equal(result.status, "pass");
    assert.equal(result.host, "lumen.example");
  });
  it("fails for a website with no public domain name", async () => {
    const result = await checkDomain({ entry: { website: "https://127.0.0.1", verification: { domain: "file" } }, login: "lumen-dev", fetch: fakeFetch([]) });
    assert.equal(result.status, "fail");
  });
});
