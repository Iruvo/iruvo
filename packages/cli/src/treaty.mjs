// EIP-712 Treaty, EIP-3009 authorization and canonical-JSON hashing.
// This module imports viem, so the CLI loads it lazily (read-only commands never pay for it).
import { getAddress, hashTypedData, isAddress, isHex, keccak256, toBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { CliError, UsageError } from "./errors.mjs";
import { clean } from "./format.mjs";

export const CHAIN_ID = 4663;
export const USDG_ADDRESS = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";

// Must match IruvoTreaty.sol TREATY_TYPEHASH exactly (field order and types).
export const TREATY_FIELDS = [
  { name: "client", type: "address" },
  { name: "provider", type: "address" },
  { name: "evaluator", type: "address" },
  { name: "budget", type: "uint256" },
  { name: "expiredAt", type: "uint64" },
  { name: "reviewWindow", type: "uint64" },
  { name: "clientAgentId", type: "uint256" },
  { name: "providerAgentId", type: "uint256" },
  { name: "descriptionHash", type: "bytes32" },
  { name: "transcriptHash", type: "bytes32" },
  { name: "nonce", type: "uint256" },
];
export const TREATY_TYPES = { Treaty: TREATY_FIELDS };
export const TREATY_TYPE_STRING = `Treaty(${TREATY_FIELDS.map((f) => `${f.type} ${f.name}`).join(",")})`;

export const RECEIVE_AUTH_TYPES = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};

export const MAX_DESCRIPTION = 280;

// ---------------------------------------------------------------- canonical JSON

/** JSON.stringify with object keys sorted recursively, no whitespace (API.md "Canonical JSON"). */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined && typeof value[k] !== "function")
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export function transcriptHash(transcript) {
  return keccak256(toBytes(canonicalJson(transcript)));
}

export function descriptionHash(description) {
  return keccak256(toBytes(description));
}

// ---------------------------------------------------------------- terms

const UINT_BITS = { budget: 256, expiredAt: 64, reviewWindow: 64, clientAgentId: 256, providerAgentId: 256, nonce: 256 };
const ADDR_FIELDS = ["client", "provider", "evaluator"];
const HASH_FIELDS = ["descriptionHash", "transcriptHash"];

function parseUint(name, v, bits) {
  let s;
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) s = String(v);
  else if (typeof v === "string" && /^\d+$/.test(v)) s = v;
  else throw new UsageError(`terms.${name} must be a non-negative integer (use a decimal string for large values)`);
  if (BigInt(s) >= 1n << BigInt(bits)) throw new UsageError(`terms.${name} does not fit in uint${bits}`);
  return BigInt(s).toString();
}

/**
 * Validate a terms object (as read from a JSON file) and return the exact Terms shape of the
 * EIP-712 type, with all numbers as decimal strings. `description` may come from the file or the flag.
 * Returns { terms, description }.
 */
export function normalizeTerms(raw, descriptionFlag) {
  let body = raw;
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new UsageError("terms file must contain a JSON object");
  let fileDescription;
  if (body.terms && typeof body.terms === "object") {
    fileDescription = body.description;
    body = body.terms;
  } else {
    fileDescription = body.description;
  }
  const known = new Set([...TREATY_FIELDS.map((f) => f.name), "description", "format"]);
  const extra = Object.keys(body).filter((k) => !known.has(k));
  if (extra.length) throw new UsageError(`unknown field(s) in terms: ${extra.map((k) => clean(k, 30)).join(", ")}`);

  const terms = {};
  for (const f of ADDR_FIELDS) {
    const v = body[f];
    if (typeof v !== "string" || !isAddress(v)) throw new UsageError(`terms.${f} must be a valid 0x address (checksum must be correct if mixed case)`);
    terms[f] = getAddress(v);
  }
  for (const f of Object.keys(UINT_BITS)) {
    if (body[f] === undefined) {
      if (f === "clientAgentId" || f === "providerAgentId" || f === "reviewWindow") {
        terms[f] = "0";
        continue;
      }
      throw new UsageError(`terms.${f} is required`);
    }
    terms[f] = parseUint(f, body[f], UINT_BITS[f]);
  }

  const description = descriptionFlag !== undefined ? descriptionFlag : typeof fileDescription === "string" ? fileDescription : undefined;
  if (description !== undefined) {
    if (description.length > MAX_DESCRIPTION) throw new UsageError(`description is ${description.length} chars, the limit is ${MAX_DESCRIPTION}`);
    const h = descriptionHash(description);
    if (body.descriptionHash !== undefined && String(body.descriptionHash).toLowerCase() !== h) {
      throw new UsageError("terms.descriptionHash does not match keccak256(description)");
    }
    terms.descriptionHash = h;
  } else if (body.descriptionHash === undefined) {
    throw new UsageError("provide --description (or terms.descriptionHash)");
  }
  for (const f of HASH_FIELDS) {
    const v = body[f] ?? (f === "descriptionHash" ? terms.descriptionHash : undefined);
    if (typeof v !== "string" || !isHex(v) || v.length !== 66) throw new UsageError(`terms.${f} must be a 32-byte 0x hex string`);
    terms[f] = v.toLowerCase();
  }

  // Return in the exact order of the EIP-712 type.
  const ordered = {};
  for (const f of TREATY_FIELDS) ordered[f.name] = terms[f.name];
  return { terms: ordered, description };
}

// ---------------------------------------------------------------- typed data

/** Check the server's schema against the fixed Treaty type, then build typed data. Refuses on any mismatch. */
export function buildTreatyTypedData(schema, terms) {
  const fail = (why) => {
    throw new CliError(`treaty schema from the API is not what this CLI signs (${why}); refusing`);
  };
  if (!schema || typeof schema !== "object" || !schema.domain || !schema.types) fail("malformed");
  if (schema.primaryType !== "Treaty") fail("primaryType");
  const fields = schema.types.Treaty;
  const typeString = Array.isArray(fields) ? `Treaty(${fields.map((f) => `${f.type} ${f.name}`).join(",")})` : "";
  if (typeString !== TREATY_TYPE_STRING) fail("Treaty type differs from the contract");
  const d = schema.domain;
  if (d.name !== "IruvoTreaty" || String(d.version) !== "1") fail("domain name/version");
  if (Number(d.chainId) !== CHAIN_ID) fail(`chainId ${clean(d.chainId, 12)} is not ${CHAIN_ID}`);
  if (typeof d.verifyingContract !== "string" || !isAddress(d.verifyingContract)) {
    fail("verifyingContract is missing (contract not deployed yet?)");
  }
  const domain = { name: "IruvoTreaty", version: "1", chainId: CHAIN_ID, verifyingContract: getAddress(d.verifyingContract) };
  const message = {};
  for (const f of TREATY_FIELDS) {
    message[f.name] = f.type.startsWith("uint") ? BigInt(terms[f.name]) : terms[f.name];
  }
  return { domain, types: TREATY_TYPES, primaryType: "Treaty", message };
}

/** JSON-safe copy of typed data (bigints as decimal strings). */
export function printableTypedData(td) {
  return {
    domain: td.domain,
    types: td.types,
    primaryType: td.primaryType,
    message: Object.fromEntries(Object.entries(td.message).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v])),
  };
}

export const treatyDigest = (td) => hashTypedData(td);

// ---------------------------------------------------------------- keys

const KEY_ENV_DEFAULT = "IRUVO_PRIVATE_KEY";

/**
 * Read the signing key from the NAMED environment variable only. Never echoes the key or,
 * if the user mistakenly passed a key as the name, that value either.
 */
export function accountFromEnv(env, nameFlag) {
  const name = nameFlag === undefined ? KEY_ENV_DEFAULT : nameFlag;
  if (/^(0x)?[0-9a-fA-F]{40,}$/.test(name) || name.length > 64) {
    throw new UsageError("--key-env takes the NAME of an environment variable, not a key. Keys are never accepted as arguments.");
  }
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new UsageError("--key-env must be a valid environment variable name");
  const value = env[name];
  if (!value) {
    throw new CliError(`environment variable ${name} is not set. Export a throwaway or dedicated agent key there; it is read from the environment only.`);
  }
  const hex = value.trim().startsWith("0x") ? value.trim() : `0x${value.trim()}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) throw new CliError(`environment variable ${name} is not a 32-byte hex private key`);
  return privateKeyToAccount(hex);
}

export function splitSignature(sig) {
  const r = `0x${sig.slice(2, 66)}`;
  const s = `0x${sig.slice(66, 130)}`;
  let v = parseInt(sig.slice(130, 132), 16);
  if (v < 27) v += 27;
  return { v, r, s };
}
