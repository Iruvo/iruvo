import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  encodeAbiParameters, getAddress, hashTypedData, keccak256, stringToHex, toBytes, concat, recoverTypedDataAddress, verifyTypedData,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { startMock, runCli, dealFixture, SCHEMA, TREATY, USDG, refHash, TRANSCRIPT } from "./helpers.mjs";

// Throwaway keys, generated here. Nothing real is ever used.
const clientKey = generatePrivateKey();
const providerKey = generatePrivateKey();
const outsiderKey = generatePrivateKey();
const client = privateKeyToAccount(clientKey);
const provider = privateKeyToAccount(providerKey);
const outsider = privateKeyToAccount(outsiderKey);

const DESCRIPTION = "csv-total: add up the notional column of the attached 12-row log";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iruvo-test-"));
const termsFile = path.join(tmp, "terms.json");

const termsInput = {
  client: client.address, provider: provider.address, evaluator: "0x00000000000000000000000000000000000000c3",
  budget: "250000", expiredAt: "1796000000", reviewWindow: 3600, clientAgentId: "0", providerAgentId: "0",
  transcriptHash: refHash(TRANSCRIPT), nonce: "42",
};

let mock;
before(async () => {
  mock = await startMock();
  fs.writeFileSync(termsFile, JSON.stringify(termsInput));
});
after(async () => {
  await mock.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const cli = (args, env) => runCli([...args, "--api", mock.url], { env });

// What the contract's treatyDigest(t) computes (IruvoTreaty.sol), written out by hand with abi.encode.
function contractDigest(terms) {
  const TYPEHASH = keccak256(toBytes("Treaty(address client,address provider,address evaluator,uint256 budget,uint64 expiredAt,uint64 reviewWindow,uint256 clientAgentId,uint256 providerAgentId,bytes32 descriptionHash,bytes32 transcriptHash,uint256 nonce)"));
  const structHash = keccak256(encodeAbiParameters(
    ["bytes32", "address", "address", "address", "uint256", "uint64", "uint64", "uint256", "uint256", "bytes32", "bytes32", "uint256"].map((type) => ({ type })),
    [TYPEHASH, terms.client, terms.provider, terms.evaluator, BigInt(terms.budget), BigInt(terms.expiredAt), BigInt(terms.reviewWindow),
      BigInt(terms.clientAgentId), BigInt(terms.providerAgentId), terms.descriptionHash, terms.transcriptHash, BigInt(terms.nonce)]
  ));
  const DOMAIN_TYPEHASH = keccak256(toBytes("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"));
  const domainSeparator = keccak256(encodeAbiParameters(
    ["bytes32", "bytes32", "bytes32", "uint256", "address"].map((type) => ({ type })),
    [DOMAIN_TYPEHASH, keccak256(toBytes("IruvoTreaty")), keccak256(toBytes("1")), 4663n, TREATY]
  ));
  return keccak256(concat(["0x1901", domainSeparator, structHash]));
}

// The CLI checksums addresses; everything else is passed through as decimal strings.
const fullTerms = () => ({
  ...termsInput,
  evaluator: getAddress(termsInput.evaluator),
  reviewWindow: String(termsInput.reviewWindow),
  descriptionHash: keccak256(stringToHex(DESCRIPTION)),
});

test("sign (client key): signature recovers to the client and the digest equals the contract's treatyDigest", async () => {
  const r = await cli(["sign", "--terms", termsFile, "--description", DESCRIPTION, "--json"], { IRUVO_PRIVATE_KEY: clientKey });
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.signer, client.address);
  assert.equal(out.role, "client");

  const t = fullTerms();
  const message = {
    client: t.client, provider: t.provider, evaluator: t.evaluator, budget: BigInt(t.budget), expiredAt: BigInt(t.expiredAt),
    reviewWindow: BigInt(t.reviewWindow), clientAgentId: 0n, providerAgentId: 0n, descriptionHash: t.descriptionHash,
    transcriptHash: t.transcriptHash, nonce: BigInt(t.nonce),
  };
  const typed = { domain: SCHEMA.domain, types: SCHEMA.types, primaryType: "Treaty", message };

  assert.equal(out.digest, hashTypedData(typed), "digest equals viem hashTypedData");
  assert.equal(out.digest, contractDigest(t), "digest equals the contract's treatyDigest computation");
  assert.equal(await recoverTypedDataAddress({ ...typed, signature: out.signature }), client.address);
  assert.ok(await verifyTypedData({ ...typed, address: client.address, signature: out.signature }));
});

test("sign (provider key) signs the same digest; both sigs would pass createTreaty", async () => {
  const a = JSON.parse((await cli(["sign", "--terms", termsFile, "--description", DESCRIPTION, "--json"], { IRUVO_PRIVATE_KEY: clientKey })).stdout);
  const b = JSON.parse((await cli(["sign", "--terms", termsFile, "--description", DESCRIPTION, "--json"], { IRUVO_PRIVATE_KEY: providerKey })).stdout);
  assert.equal(b.role, "provider");
  assert.equal(a.digest, b.digest);
  assert.notEqual(a.signature, b.signature);
});

test("sign human output prints signer, digest and signature, never the key", async () => {
  const r = await cli(["sign", "--terms", termsFile, "--description", DESCRIPTION], { IRUVO_PRIVATE_KEY: clientKey });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /digest\s+0x[0-9a-f]{64}/);
  assert.match(r.stdout, /signature\s+0x[0-9a-f]{130}/);
  for (const text of [r.stdout, r.stderr]) {
    assert.ok(!text.includes(clientKey), "key (0x form) not printed");
    assert.ok(!text.includes(clientKey.slice(2)), "key (bare hex) not printed");
  }
});

test("sign reads the key only from the named env var (--key-env)", async () => {
  const r = await cli(["sign", "--terms", termsFile, "--description", DESCRIPTION, "--key-env", "MY_AGENT_KEY", "--json"], { MY_AGENT_KEY: providerKey });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).signer, provider.address);
});

test("sign refuses when the env var is missing", async () => {
  const r = await cli(["sign", "--terms", termsFile, "--description", DESCRIPTION]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /environment variable IRUVO_PRIVATE_KEY is not set/);
  assert.equal(r.stdout, "");
});

test("sign and auth-fund accept no key argument at all", async () => {
  for (const cmd of [["sign", "--terms", termsFile, "--description", DESCRIPTION], ["auth-fund", "--job", "17"]]) {
    for (const flag of [["--key", clientKey], ["--private-key", clientKey], [`--private-key=${clientKey}`], ["--pk", clientKey], ["--mnemonic", "test test test"]]) {
      const r = await cli([...cmd, ...flag]);
      assert.equal(r.code, 2, `${cmd[0]} ${flag[0]}`);
      assert.match(r.stderr, /never accepts a private key as an argument/);
      assert.ok(!r.stderr.includes(clientKey) && !r.stdout.includes(clientKey), "key not echoed");
    }
    // A key pasted where the variable NAME belongs is refused without echoing it.
    const r = await cli([...cmd, "--key-env", clientKey]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /takes the NAME of an environment variable/);
    assert.ok(!r.stderr.includes(clientKey.slice(2)));
  }
});

test("sign refuses an invalid key value without echoing it", async () => {
  const r = await cli(["sign", "--terms", termsFile, "--description", DESCRIPTION], { IRUVO_PRIVATE_KEY: "not-a-key-hunter2" });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /not a 32-byte hex private key/);
  assert.ok(!r.stderr.includes("hunter2"));
});

test("sign refuses a key that is neither client nor provider", async () => {
  const r = await cli(["sign", "--terms", termsFile, "--description", DESCRIPTION], { IRUVO_PRIVATE_KEY: outsiderKey });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /neither terms\.client nor terms\.provider/);
  assert.ok(!r.stderr.includes(outsiderKey.slice(2)));
});

test("sign --print-typed-data needs no key and matches the digest", async () => {
  const r = await cli(["sign", "--terms", termsFile, "--description", DESCRIPTION, "--print-typed-data"]);
  assert.equal(r.code, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.primaryType, "Treaty");
  assert.deepEqual(j.domain, { name: "IruvoTreaty", version: "1", chainId: 4663, verifyingContract: TREATY });
  assert.equal(j.message.budget, "250000");
  assert.equal(j.message.descriptionHash, keccak256(stringToHex(DESCRIPTION)));
  assert.equal(j.digest, contractDigest(fullTerms()));
});

test("sign validates terms: bad address, description too long, hash mismatch, unknown field", async () => {
  const write = (o) => { const f = path.join(tmp, `t-${Math.random().toString(16).slice(2)}.json`); fs.writeFileSync(f, JSON.stringify(o)); return f; };
  const env = { IRUVO_PRIVATE_KEY: clientKey };
  let r = await cli(["sign", "--terms", write({ ...termsInput, client: "0x123" }), "--description", DESCRIPTION], env);
  assert.equal(r.code, 2); assert.match(r.stderr, /terms\.client must be a valid 0x address/);
  r = await cli(["sign", "--terms", termsFile, "--description", "x".repeat(281)], env);
  assert.equal(r.code, 2); assert.match(r.stderr, /limit is 280/);
  r = await cli(["sign", "--terms", write({ ...termsInput, descriptionHash: "0x" + "00".repeat(32) }), "--description", DESCRIPTION], env);
  assert.equal(r.code, 2); assert.match(r.stderr, /does not match keccak256\(description\)/);
  r = await cli(["sign", "--terms", write({ ...termsInput, extra: 1 }), "--description", DESCRIPTION], env);
  assert.equal(r.code, 2); assert.match(r.stderr, /unknown field/);
  r = await cli(["sign", "--terms", path.join(tmp, "missing.json"), "--description", DESCRIPTION], env);
  assert.equal(r.code, 2); assert.match(r.stderr, /cannot read terms file/);
});

test("sign refuses a server schema that differs from the contract's Treaty type", async () => {
  const bad = structuredClone(SCHEMA);
  bad.types.Treaty = bad.types.Treaty.filter((f) => f.name !== "nonce");
  mock.state.schema = bad;
  try {
    const r = await cli(["sign", "--terms", termsFile, "--description", DESCRIPTION], { IRUVO_PRIVATE_KEY: clientKey });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /not what this CLI signs/);
    mock.state.schema = { ...SCHEMA, domain: { ...SCHEMA.domain, chainId: 1 } };
    const r2 = await cli(["sign", "--terms", termsFile, "--description", DESCRIPTION], { IRUVO_PRIVATE_KEY: clientKey });
    assert.equal(r2.code, 1);
    assert.match(r2.stderr, /chainId 1 is not 4663/);
    mock.state.schema = { ...SCHEMA, domain: { ...SCHEMA.domain, verifyingContract: null } };
    const r3 = await cli(["sign", "--terms", termsFile, "--description", DESCRIPTION], { IRUVO_PRIVATE_KEY: clientKey });
    assert.equal(r3.code, 1);
    assert.match(r3.stderr, /verifyingContract is missing/);
  } finally {
    mock.state.schema = SCHEMA;
  }
});

test("relay-treaty posts terms, description and both signatures", async () => {
  const env = { IRUVO_PRIVATE_KEY: clientKey };
  const cs = JSON.parse((await cli(["sign", "--terms", termsFile, "--description", DESCRIPTION, "--json"], env)).stdout).signature;
  const ps = JSON.parse((await cli(["sign", "--terms", termsFile, "--description", DESCRIPTION, "--json"], { IRUVO_PRIVATE_KEY: providerKey })).stdout).signature;
  const r = await cli(["relay-treaty", "--terms", termsFile, "--description", DESCRIPTION, "--client-sig", cs, "--provider-sig", ps]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /jobId\s+18/);
  const post = mock.state.requests.findLast((q) => q.path === "/api/v1/relay/treaty");
  assert.equal(post.method, "POST");
  assert.deepEqual(post.body, { terms: fullTerms(), description: DESCRIPTION, clientSig: cs, providerSig: ps });
  assert.equal(post.body.terms.budget, "250000", "numbers are strings");

  const bad = await cli(["relay-treaty", "--terms", termsFile, "--description", DESCRIPTION, "--client-sig", "0x12", "--provider-sig", ps]);
  assert.equal(bad.code, 2);
  const noDesc = await cli(["relay-treaty", "--terms", termsFile, "--client-sig", cs, "--provider-sig", ps]);
  assert.equal(noDesc.code, 2, "the relayer needs the description text, a hash alone is not enough");
});

// ---------------------------------------------------------------- auth-fund

const authDeal = () =>
  dealFixture({ status: "created", jobId: 17, client: { ...dealFixture().client, address: client.address } });

function authTyped(body, from, to, value) {
  return {
    domain: { name: "Global Dollar", version: "1", chainId: 4663, verifyingContract: USDG },
    types: { ReceiveWithAuthorization: [
      { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" } ] },
    primaryType: "ReceiveWithAuthorization",
    message: { from, to, value, validAfter: BigInt(body.authorization.validAfter), validBefore: BigInt(body.authorization.validBefore), nonce: body.authorization.nonce },
  };
}

test("auth-fund builds an EIP-3009 ReceiveWithAuthorization that recovers to the client", async () => {
  mock.state.deal = authDeal();
  const before = Math.floor(Date.now() / 1000);
  const r = await cli(["auth-fund", "--job", "17"], { IRUVO_PRIVATE_KEY: clientKey });
  assert.equal(r.code, 0, r.stderr);
  const body = JSON.parse(r.stdout);
  assert.equal(body.jobId, 17);
  assert.deepEqual(Object.keys(body.authorization).sort(), ["nonce", "r", "s", "v", "validAfter", "validBefore"]);
  assert.equal(body.authorization.validAfter, "0");
  assert.match(body.authorization.nonce, /^0x[0-9a-f]{64}$/);
  assert.ok([27, 28].includes(body.authorization.v));
  const validBefore = Number(body.authorization.validBefore);
  assert.ok(validBefore >= before + 3590 && validBefore <= before + 3700, "default lifetime is about one hour");

  const typed = authTyped(body, client.address, TREATY, 250000n);
  const signature = "0x" + body.authorization.r.slice(2) + body.authorization.s.slice(2) + body.authorization.v.toString(16);
  assert.equal(await recoverTypedDataAddress({ ...typed, signature }), client.address);
  // to = treaty and value = budget are bound by the signature: a different value must not recover to the client.
  const wrong = authTyped(body, client.address, TREATY, 250001n);
  assert.notEqual(await recoverTypedDataAddress({ ...wrong, signature }), client.address);
  assert.ok(!r.stdout.includes(clientKey.slice(2)) && !r.stderr.includes(clientKey.slice(2)));
});

test("auth-fund --send posts the body to /api/v1/relay/fund", async () => {
  mock.state.deal = authDeal();
  const r = await cli(["auth-fund", "--job", "17", "--deal", "d_8fk2q9x1", "--send"], { IRUVO_PRIVATE_KEY: clientKey });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /funded job\s+17/);
  const post = mock.state.requests.findLast((q) => q.path === "/api/v1/relay/fund");
  assert.equal(post.method, "POST");
  assert.equal(post.body.jobId, 17);
  assert.ok(post.body.authorization.r && post.body.authorization.s);
});

test("auth-fund refuses: wrong signer, unknown job, token mismatch, no treaty, budget mismatch", async () => {
  mock.state.deal = authDeal();
  const env = { IRUVO_PRIVATE_KEY: clientKey };
  let r = await cli(["auth-fund", "--job", "17"], { IRUVO_PRIVATE_KEY: outsiderKey });
  assert.equal(r.code, 1); assert.match(r.stderr, /is not the client of this deal/);

  r = await cli(["auth-fund", "--job", "99"], env);
  assert.equal(r.code, 1); assert.match(r.stderr, /no deal with job id 99/);

  r = await cli(["auth-fund", "--job", "17"]);
  assert.equal(r.code, 1); assert.match(r.stderr, /IRUVO_PRIVATE_KEY is not set/);

  r = await cli(["auth-fund", "--job", "17", "--budget-raw", "1", "--deal", "d_8fk2q9x1"], env);
  assert.equal(r.code, 1); assert.match(r.stderr, /differs from the deal budget/);

  mock.state.contracts = { ...mock.state.contracts, token: "0x000000000000000000000000000000000000dEaD" };
  r = await cli(["auth-fund", "--job", "17"], env);
  assert.equal(r.code, 1); assert.match(r.stderr, /not the USDG address/);

  mock.state.contracts = { ...mock.state.contracts, token: USDG, treaty: null };
  r = await cli(["auth-fund", "--job", "17"], env);
  assert.equal(r.code, 1); assert.match(r.stderr, /not deployed yet/);
  mock.state.contracts = { ...mock.state.contracts, treaty: TREATY };

  r = await cli(["auth-fund"], env);
  assert.equal(r.code, 2);
});
