/**
 * Proves that a team uses Altana, onchain:
 *
 *   attribution  a successful transaction whose ERC 8021 tag carries `altana`
 *                and the team's app code (createClient({ appCode }) in the SDK)
 *   wallet       a Smart Agentic Wallet with at least one active key in the
 *                Keystore
 *
 * Chains, networks, RPCs and Keystore addresses come from taxonomy.json.
 * A fail means the proof is wrong; an error means an RPC could not answer.
 * Clients are injected so tests never touch the network.
 */
import { parseAttribution } from "@altananetwork/sdk";
import { createPublicClient, http } from "viem";
import { chainLabel, code, isPlainObject, jsonEqual, networkConfig } from "./util.mjs";
import { ADDRESS_PATTERN, APP_CODE_PATTERN, NETWORKS, PROOF_FIELDS, TX_PATTERN } from "./validate.mjs";

/** @typedef {import("./util.mjs").Problem} Problem */

/**
 * @typedef {object} ProofResult
 * @property {number} index
 * @property {any} proof
 * @property {string} label   Like `attribution on BNB Chain mainnet`.
 * @property {"pass" | "fail" | "error" | "skipped"} status
 * @property {string} message
 * @property {string} [fix]
 */

/**
 * @typedef {object} ProofClient  The part of a viem public client the proofs use.
 * @property {(args: { hash: `0x${string}` }) => Promise<any>} getTransaction
 * @property {(args: { hash: `0x${string}` }) => Promise<any>} getTransactionReceipt
 * @property {(args: any) => Promise<any>} readContract
 */

export const RPC_TIMEOUT_MS = 10_000;

/** The Keystore's read for a wallet's active key ids. */
export const KEYSTORE_ABI = Object.freeze([
  {
    name: "getKeys",
    type: "function",
    stateMutability: "view",
    inputs: [{ name: "user", type: "address" }],
    outputs: [{ type: "bytes32[]" }],
  },
]);

const ALTANA_CODE = "altana";
const NOT_FOUND = new Set(["TransactionNotFoundError", "TransactionReceiptNotFoundError"]);

/**
 * Makes one viem client per RPC URL.
 * @param {{ timeoutMs?: number }} [options]
 * @returns {(config: { rpc: string }) => ProofClient}
 */
export function createClientFactory({ timeoutMs = RPC_TIMEOUT_MS } = {}) {
  const clients = new Map();
  return (config) => {
    if (!clients.has(config.rpc)) {
      clients.set(config.rpc, createPublicClient({ transport: http(config.rpc, { timeout: timeoutMs, retryCount: 2 }) }));
    }
    return clients.get(config.rpc);
  };
}

/** @param {unknown} err */
function isNotFound(err) {
  for (let e = /** @type {any} */ (err); e; e = e.cause) {
    if (NOT_FOUND.has(e.name)) return true;
  }
  return false;
}

/** @param {unknown} err */
function rpcReason(err) {
  const e = /** @type {any} */ (err);
  return String(e?.shortMessage ?? e?.name ?? "unknown error").split("\n")[0].replace(/\.+$/, "");
}

const shortHash = (hash) => `${hash.slice(0, 10)}...${hash.slice(-6)}`;

/**
 * Whether a proof has every field right, so it can be checked onchain.
 * @param {unknown} proof
 * @param {any} taxonomy
 */
export function isCheckableProof(proof, taxonomy) {
  if (!isPlainObject(proof)) return false;
  const p = /** @type {Record<string, any>} */ (proof);
  const fields = PROOF_FIELDS[p.type];
  if (!fields || Object.keys(p).some((key) => !fields.includes(key))) return false;
  if (!NETWORKS.includes(p.network) || !networkConfig(taxonomy, p.chain, p.network)) return false;
  if (p.type === "attribution") return typeof p.tx === "string" && TX_PATTERN.test(p.tx) && typeof p.appCode === "string" && APP_CODE_PATTERN.test(p.appCode);
  return typeof p.address === "string" && ADDRESS_PATTERN.test(p.address);
}

/** @param {any} proof @param {any} taxonomy */
export function proofLabel(proof, taxonomy) {
  const kind = proof?.type === "wallet" ? "Wallet" : proof?.type === "attribution" ? "Attribution" : "Proof";
  if (typeof proof?.chain !== "string" || typeof proof?.network !== "string") return kind;
  return `${kind} on ${chainLabel(taxonomy, proof.chain)} ${proof.network}`;
}

/**
 * @param {{ proof: any, taxonomy: any, client: ProofClient, parse?: (input: `0x${string}`) => { codes: string[] } | undefined }} input
 * @returns {Promise<Omit<ProofResult, "index" | "proof" | "label">>}
 */
export async function checkAttribution({ proof, taxonomy, client, parse = parseAttribution }) {
  const where = `${chainLabel(taxonomy, proof.chain)} ${proof.network}`;
  const tx = code(shortHash(proof.tx));
  const notFound = {
    status: "fail",
    message: `Transaction ${tx} was not found on ${where}.`,
    fix: "Check the hash, and that chain and network match where the transaction was sent.",
  };
  const unreachable = (err) => ({ status: "error", message: `Could not reach the ${where} RPC: ${rpcReason(err)}.` });
  const hash = /** @type {`0x${string}`} */ (proof.tx.toLowerCase());

  let transaction;
  try {
    transaction = await client.getTransaction({ hash });
  } catch (err) {
    return isNotFound(err) ? notFound : unreachable(err);
  }
  if (!transaction) return notFound;
  if (transaction.blockNumber == null) {
    return { status: "error", message: `Transaction ${tx} on ${where} is not confirmed yet.` };
  }

  let receipt;
  try {
    receipt = await client.getTransactionReceipt({ hash });
  } catch (err) {
    return isNotFound(err) ? { status: "error", message: `Transaction ${tx} on ${where} is not confirmed yet.` } : unreachable(err);
  }
  if (receipt?.status !== "success") {
    return { status: "fail", message: `Transaction ${tx} failed on ${where}.`, fix: "Use a transaction that went through." };
  }

  const tag = typeof transaction.input === "string" ? parse(transaction.input) : undefined;
  const sendFix = `Send a transaction with ${code(`createClient({ appCode: "${proof.appCode}" })`)} and use its hash.`;
  if (!tag || !Array.isArray(tag.codes)) {
    return { status: "fail", message: `Transaction ${tx} has no attribution tag.`, fix: sendFix };
  }
  if (!tag.codes.includes(ALTANA_CODE)) {
    return { status: "fail", message: `The tag on transaction ${tx} does not include ${code(ALTANA_CODE)}.`, fix: "Use a transaction sent through the Altana SDK." };
  }
  if (!tag.codes.includes(proof.appCode)) {
    const others = tag.codes.filter((c) => c !== ALTANA_CODE);
    return {
      status: "fail",
      message: others.length
        ? `The tag on transaction ${tx} has ${others.map((c) => code(c)).join(", ")}, not ${code(proof.appCode)}.`
        : `The tag on transaction ${tx} has no app code, only ${code(ALTANA_CODE)}.`,
      fix: `Set appCode to the code your app sends, or ${sendFix.charAt(0).toLowerCase()}${sendFix.slice(1)}`,
    };
  }
  return { status: "pass", message: `Transaction ${tx} on ${where} carries ${code(ALTANA_CODE)} and ${code(proof.appCode)}.` };
}

/**
 * @param {{ proof: any, taxonomy: any, client: ProofClient }} input
 * @returns {Promise<Omit<ProofResult, "index" | "proof" | "label">>}
 */
export async function checkWallet({ proof, taxonomy, client }) {
  const where = `${chainLabel(taxonomy, proof.chain)} ${proof.network}`;
  const config = networkConfig(taxonomy, proof.chain, proof.network);
  const wallet = code(proof.address);
  let keys;
  try {
    keys = await client.readContract({
      address: /** @type {`0x${string}`} */ (config.keyStore.toLowerCase()),
      abi: KEYSTORE_ABI,
      functionName: "getKeys",
      args: [proof.address.toLowerCase()],
    });
  } catch (err) {
    return { status: "error", message: `Could not read the Keystore on ${where}: ${rpcReason(err)}.` };
  }
  if (!Array.isArray(keys) || keys.length === 0) {
    return {
      status: "fail",
      message: `The wallet ${wallet} has no active key in the Keystore on ${where}.`,
      fix: "Use a Smart Agentic Wallet made with the Altana SDK on that chain and network, with at least one active key.",
    };
  }
  const count = keys.length === 1 ? "1 active key" : `${keys.length} active keys`;
  return { status: "pass", message: `The wallet ${wallet} has ${count} in the Keystore on ${where}.` };
}

/**
 * The chains and status a set of proofs supports: the unique chains in
 * taxonomy order, and `mainnet` when any proof is on a mainnet.
 * @param {{ chain: string, network: string }[]} proofs
 * @param {any} taxonomy
 */
export function deriveChainsAndStatus(proofs, taxonomy) {
  const used = new Set(proofs.map((p) => p.chain));
  const chains = taxonomy.chains.map((c) => c.id).filter((id) => used.has(id));
  const status = proofs.some((p) => p.network === "mainnet") ? "mainnet" : "testnet";
  return { chains, status };
}

const andList = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

/**
 * Compares the declared chains and status with what the proofs support.
 * @param {any} entry
 * @param {{ chains: string[], status: string }} derived
 * @param {any} taxonomy
 * @returns {Problem[]}
 */
export function consistencyProblems(entry, derived, taxonomy) {
  /** @type {Problem[]} */
  const problems = [];
  if (!jsonEqual(entry.chains, derived.chains)) {
    const on = andList(derived.chains.map((id) => chainLabel(taxonomy, id)));
    const value = `"chains": [${derived.chains.map((id) => `"${id}"`).join(", ")}]`;
    problems.push({ field: "chains", message: `Your proofs are on ${on}, but chains is ${code(entry.chains)}.`, fix: `Set ${code(value)}.` });
  }
  if (entry.status !== derived.status) {
    problems.push({
      field: "status",
      message: derived.status === "mainnet" ? `A proof is on a mainnet, but status is ${code(entry.status)}.` : `Every proof is on a testnet, but status is ${code(entry.status)}.`,
      fix: `Set ${code(`"status": "${derived.status}"`)}.`,
    });
  }
  return problems;
}

/**
 * Checks every proof of an entry, then whether its chains and status match.
 *
 * The match uses every declared proof. A listing passes only when every proof
 * passes, so at that point these are exactly the chains of the passing proofs,
 * and a team learns about a mismatch in the same run as a broken proof.
 *
 * @param {{ entry: any, taxonomy: any, getClient?: (config: any) => ProofClient, parse?: Function }} input
 * @returns {Promise<{ proofs: ProofResult[], consistency: Problem[] }>}
 */
export async function checkProofs({ entry, taxonomy, getClient = createClientFactory(), parse }) {
  const declared = Array.isArray(entry?.verification?.proofs) ? entry.verification.proofs : [];
  const proofs = await Promise.all(
    declared.map(async (proof, index) => {
      const label = proofLabel(proof, taxonomy);
      if (!isCheckableProof(proof, taxonomy)) {
        return { index, proof, label, status: "skipped", message: "Not checked until the format problems are fixed." };
      }
      const client = getClient(networkConfig(taxonomy, proof.chain, proof.network));
      const result =
        proof.type === "attribution"
          ? await checkAttribution({ proof, taxonomy, client, ...(parse ? { parse } : {}) })
          : await checkWallet({ proof, taxonomy, client });
      return { index, proof, label, ...result };
    }),
  );

  const chainsValid = Array.isArray(entry?.chains) && typeof entry?.status === "string";
  const allCheckable = declared.length > 0 && declared.every((p) => isCheckableProof(p, taxonomy));
  const consistency = chainsValid && allCheckable ? consistencyProblems(entry, deriveChainsAndStatus(declared, taxonomy), taxonomy) : [];
  return { proofs, consistency };
}
