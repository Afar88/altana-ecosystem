import { attributionTag } from "@altananetwork/sdk";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  KEYSTORE_ABI,
  checkAttribution,
  checkProofs,
  checkWallet,
  consistencyProblems,
  deriveChainsAndStatus,
} from "../scripts/lib/proofs.mjs";
import { TX, WALLET, assertCopy, fakeClient, goodEntry, namedError, taxonomy } from "./helpers.mjs";

const copyOk = (result) => assertCopy(`${result.message} ${result.fix ?? ""}`);
const attribution = { type: "attribution", chain: "bnb-chain", network: "mainnet", appCode: "lumen_labs", tx: TX };
const wallet = { type: "wallet", chain: "celo", network: "testnet", address: WALLET };

/** A call's data with a real SDK tag on the end. */
const tagged = (codes) => `0xa9059cbb${"00".repeat(64)}${attributionTag(codes).slice(2)}`;
const mined = (input) => ({ hash: TX, blockNumber: 123n, input });

describe("attribution proof", () => {
  it("passes for a successful transaction tagged altana and the app code", async () => {
    const client = fakeClient({ tx: mined(tagged(["altana", "lumen_labs"])), receipt: { status: "success" } });
    const result = await checkAttribution({ proof: attribution, taxonomy, client });
    assert.equal(result.status, "pass", JSON.stringify(result));
    assert.deepEqual(client.calls.map(([name]) => name), ["getTransaction", "getTransactionReceipt"]);
    assert.equal(client.calls[0][1].hash, TX.toLowerCase());
    copyOk(result);
  });

  it("finds the tag in the middle of a relayed transaction's input", async () => {
    const wrapped = `0x12345678${tagged(["altana", "lumen_labs"]).slice(2)}${"00".repeat(40)}`;
    const client = fakeClient({ tx: mined(wrapped), receipt: { status: "success" } });
    assert.equal((await checkAttribution({ proof: attribution, taxonomy, client })).status, "pass");
  });

  it("fails when the transaction is not found", async () => {
    for (const client of [fakeClient({ txError: namedError("TransactionNotFoundError") }), fakeClient({ tx: null })]) {
      const result = await checkAttribution({ proof: attribution, taxonomy, client });
      assert.equal(result.status, "fail");
      assert.match(result.message, /not found on BNB Chain mainnet/);
      copyOk(result);
    }
  });

  it("fails when the transaction reverted", async () => {
    const client = fakeClient({ tx: mined(tagged(["altana", "lumen_labs"])), receipt: { status: "reverted" } });
    const result = await checkAttribution({ proof: attribution, taxonomy, client });
    assert.equal(result.status, "fail");
    copyOk(result);
  });

  it("fails when there is no tag", async () => {
    const client = fakeClient({ tx: mined("0xa9059cbb"), receipt: { status: "success" } });
    const result = await checkAttribution({ proof: attribution, taxonomy, client });
    assert.equal(result.status, "fail");
    assert.match(result.fix, /createClient\(\{ appCode: "lumen_labs" \}\)/);
    copyOk(result);
  });

  it("fails when the tag lacks altana", async () => {
    const client = fakeClient({ tx: mined(tagged(["lumen_labs"])), receipt: { status: "success" } });
    const result = await checkAttribution({ proof: attribution, taxonomy, client });
    assert.equal(result.status, "fail");
    assert.match(result.message, /does not include `altana`/);
    copyOk(result);
  });

  it("fails when the tag has another app code", async () => {
    const client = fakeClient({ tx: mined(tagged(["altana", "someone_else"])), receipt: { status: "success" } });
    const result = await checkAttribution({ proof: attribution, taxonomy, client });
    assert.equal(result.status, "fail");
    assert.match(result.message, /`someone_else`, not `lumen_labs`/);
    copyOk(result);
  });

  it("is an error when the RPC can not answer", async () => {
    const http = namedError("HttpRequestError", "HTTP request failed.");
    for (const client of [fakeClient({ txError: http }), fakeClient({ tx: mined("0x"), receiptError: namedError("TimeoutError") })]) {
      const result = await checkAttribution({ proof: attribution, taxonomy, client });
      assert.equal(result.status, "error");
      copyOk(result);
    }
  });

  it("is an error, not a fail, while the transaction is pending", async () => {
    const pending = await checkAttribution({ proof: attribution, taxonomy, client: fakeClient({ tx: { input: "0x", blockNumber: null } }) });
    assert.equal(pending.status, "error");
    const noReceipt = await checkAttribution({
      proof: attribution,
      taxonomy,
      client: fakeClient({ tx: mined("0x"), receiptError: namedError("TransactionReceiptNotFoundError") }),
    });
    assert.equal(noReceipt.status, "error");
  });
});

describe("wallet proof", () => {
  it("passes with at least one key, reading the network's Keystore", async () => {
    const client = fakeClient({ keys: [`0x${"01".repeat(32)}`, `0x${"02".repeat(32)}`] });
    const result = await checkWallet({ proof: wallet, taxonomy, client });
    assert.equal(result.status, "pass");
    assert.match(result.message, /2 active keys in the Keystore on Celo testnet/);
    const [, args] = client.calls[0];
    assert.equal(args.address, taxonomy.chains[2].networks.testnet.keyStore.toLowerCase());
    assert.equal(args.functionName, "getKeys");
    assert.deepEqual(args.args, [WALLET.toLowerCase()]);
    assert.equal(args.abi, KEYSTORE_ABI);
    copyOk(result);
  });

  it("fails with no keys", async () => {
    const result = await checkWallet({ proof: wallet, taxonomy, client: fakeClient({ keys: [] }) });
    assert.equal(result.status, "fail");
    assert.match(result.fix, /Smart Agentic Wallet/);
    copyOk(result);
  });

  it("is an error when the RPC can not answer", async () => {
    const result = await checkWallet({ proof: wallet, taxonomy, client: fakeClient({ readError: namedError("HttpRequestError") }) });
    assert.equal(result.status, "error");
    copyOk(result);
  });
});

describe("chains and status", () => {
  it("derives unique chains in taxonomy order", () => {
    const proofs = [
      { chain: "celo", network: "testnet" },
      { chain: "bnb-chain", network: "testnet" },
      { chain: "celo", network: "testnet" },
    ];
    assert.deepEqual(deriveChainsAndStatus(proofs, taxonomy), { chains: ["bnb-chain", "celo"], status: "testnet" });
  });

  it("is mainnet when any proof is on a mainnet", () => {
    const proofs = [
      { chain: "ethereum", network: "testnet" },
      { chain: "celo", network: "mainnet" },
    ];
    assert.deepEqual(deriveChainsAndStatus(proofs, taxonomy), { chains: ["ethereum", "celo"], status: "mainnet" });
  });

  it("says what to set when the entry does not match", () => {
    const problems = consistencyProblems({ chains: ["celo", "bnb-chain"], status: "testnet" }, { chains: ["bnb-chain", "celo"], status: "mainnet" }, taxonomy);
    assert.equal(problems.length, 2);
    assert.match(problems[0].fix, /"chains": \["bnb-chain", "celo"\]/);
    assert.match(problems[0].message, /BNB Chain and Celo/);
    assert.match(problems[1].fix, /"status": "mainnet"/);
    for (const p of problems) copyOk(p);
  });

  it("finds no problem when the entry matches", () => {
    assert.deepEqual(consistencyProblems({ chains: ["celo"], status: "testnet" }, { chains: ["celo"], status: "testnet" }, taxonomy), []);
  });
});

describe("checkProofs", () => {
  const clients = {
    56: fakeClient({ tx: mined(tagged(["altana", "lumen_labs"])), receipt: { status: "success" } }),
    11142220: fakeClient({ keys: [`0x${"01".repeat(32)}`] }),
  };
  const getClient = (config) => clients[config.chainId];

  it("checks every proof on its own network and matches chains and status", async () => {
    const { proofs, consistency } = await checkProofs({ entry: goodEntry(), taxonomy, getClient });
    assert.deepEqual(proofs.map((p) => [p.label, p.status]), [
      ["Attribution on BNB Chain mainnet", "pass"],
      ["Wallet on Celo testnet", "pass"],
    ]);
    assert.deepEqual(consistency, []);
  });

  it("reports a mismatch in the same run as the proofs", async () => {
    const entry = { ...goodEntry(), chains: ["celo"], status: "testnet" };
    const { consistency } = await checkProofs({ entry, taxonomy, getClient });
    assert.deepEqual(consistency.map((p) => p.field), ["chains", "status"]);
  });

  it("skips a proof with format problems", async () => {
    const entry = goodEntry();
    entry.verification.proofs[0].tx = "0x12";
    const { proofs, consistency } = await checkProofs({ entry, taxonomy, getClient });
    assert.equal(proofs[0].status, "skipped");
    assert.equal(proofs[1].status, "pass");
    assert.deepEqual(consistency, []);
  });
});
