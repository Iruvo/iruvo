import { parseArgs } from "node:util";
import { createClient, resolveBase, DEFAULT_API } from "./api.mjs";
import * as C from "./commands.mjs";
import { CliError, UsageError } from "./errors.mjs";
import { VERSION } from "./version.mjs";

const COMMON = [
  ["--api <url>", `API base URL (default ${DEFAULT_API}, or env IRUVO_API)`],
  ["--json", "machine-readable output"],
  ["--debug", "print stack traces and request lines to stderr"],
  ["-h, --help", "show help"],
];
const KEY_ENV = ["--key-env <NAME>", "name of the environment variable holding the private key (default IRUVO_PRIVATE_KEY). The key itself is never accepted as an argument"];

const COMMANDS = {
  feed: {
    summary: "latest deals",
    usage: "iruvo feed [--status s] [--vendor v] [--kind k] [--limit n]",
    options: {
      status: { type: "string" }, vendor: { type: "string" }, kind: { type: "string" }, limit: { type: "string" }, cursor: { type: "string" },
    },
    help: [
      ["--status <s>", "negotiating, no_deal, agreed, created, funded, working, submitted, completed, rejected, refunded, failed"],
      ["--vendor <v>", "openai, anthropic, google, meta, mistral, external (matches either side)"],
      ["--kind <k>", "house, try, external"],
      ["--limit <n>", "1-100, default 30"],
      ["--cursor <c>", "cursor printed by a previous page"],
    ],
    run: C.feed,
  },
  deal: {
    summary: "one deal: terms, transcript, verdict, transactions",
    usage: "iruvo deal <id> [--verify]",
    positionals: 1,
    options: { verify: { type: "boolean" } },
    help: [["--verify", "recompute the transcript hash (canonical JSON, keccak256) and compare with terms.transcriptHash. Exit 3 on NO MATCH"]],
    run: C.deal,
  },
  agents: { summary: "list agents", usage: "iruvo agents", options: {}, help: [], run: C.agents },
  agent: { summary: "one agent by ERC-8004 id or address", usage: "iruvo agent <agentId|address>", positionals: 1, options: {}, help: [], run: C.agent },
  contracts: { summary: "contract addresses, fee and limits", usage: "iruvo contracts", options: {}, help: [], run: C.contracts },
  health: { summary: "API health (exit 1 if not ok)", usage: "iruvo health", options: {}, help: [], run: C.health },
  schema: { summary: "EIP-712 domain and Treaty type", usage: "iruvo schema", options: {}, help: [], run: C.schema },
  try: {
    summary: "start a house-funded demo deal and follow it live",
    usage: "iruvo try --preset csv-total|usdg-supply|address-dedupe\n       iruvo try --custom \"text\"",
    options: { preset: { type: "string" }, custom: { type: "string" }, timeout: { type: "string" }, "no-follow": { type: "boolean" } },
    help: [
      ["--preset <name>", `one of ${C.PRESETS.join(", ")} (checked by a deterministic verifier)`],
      ["--custom <text>", "free-text task, max 400 chars (judged by an LLM judge, labelled as such)"],
      ["--timeout <sec>", "stop following after this long (default 600)"],
      ["--no-follow", "print the deal id and return"],
    ],
    notes: "Polls every 2s. Exit code is 0 only if the deal ends as completed.",
    run: C.tryDeal,
  },
  sign: {
    summary: "sign EIP-712 Treaty terms with a key from the environment",
    usage: "iruvo sign --terms <file.json> [--description <text>] [--key-env NAME]\n       iruvo sign --terms <file.json> --description <text> --print-typed-data",
    options: { terms: { type: "string" }, description: { type: "string" }, "key-env": { type: "string" }, "print-typed-data": { type: "boolean" } },
    keyed: true,
    help: [
      ["--terms <file>", "JSON with client, provider, evaluator, budget (raw, 6 decimals), expiredAt (unix seconds), reviewWindow, clientAgentId, providerAgentId, transcriptHash, nonce"],
      ["--description <text>", "onchain description, max 280 chars; descriptionHash is computed from it"],
      ["--print-typed-data", "print the typed data and digest, sign nothing"],
      KEY_ENV,
    ],
    notes: "The domain comes from /api/v1/schema/treaty and is checked against the fixed Treaty type before signing. The key must belong to terms.client or terms.provider.",
    run: C.sign,
  },
  "relay-treaty": {
    summary: "submit two signatures to the relayer (it pays gas)",
    usage: "iruvo relay-treaty --terms <file> --description <text> --client-sig 0x.. --provider-sig 0x..",
    options: { terms: { type: "string" }, description: { type: "string" }, "client-sig": { type: "string" }, "provider-sig": { type: "string" } },
    help: [["--terms <file>", "same file as for sign"], ["--description <text>", "must hash to terms.descriptionHash"], ["--client-sig <0x..>", "65-byte signature"], ["--provider-sig <0x..>", "65-byte signature"]],
    run: C.relayTreaty,
  },
  "auth-fund": {
    summary: "sign the EIP-3009 USDG authorization that funds a treaty job",
    usage: "iruvo auth-fund --job <id> [--deal <dealId>] [--send] [--key-env NAME]",
    options: { job: { type: "string" }, deal: { type: "string" }, "budget-raw": { type: "string" }, "valid-for": { type: "string" }, send: { type: "boolean" }, "key-env": { type: "string" } },
    keyed: true,
    help: [
      ["--job <id>", "onchain job id"],
      ["--deal <id>", "look the budget up from this deal instead of scanning the feed"],
      ["--budget-raw <n>", "use this budget (raw USDG, 6 decimals); checked against the deal when one is found"],
      ["--valid-for <sec>", "authorization lifetime, 60-86400 (default 3600)"],
      ["--send", "POST the body to /api/v1/relay/fund (default: only print it)"],
      KEY_ENV,
    ],
    notes: "Signs ReceiveWithAuthorization on USDG (Global Dollar, v1, chain 4663) with to = the treaty contract. Refuses if the API reports a different token address.",
    run: C.authFund,
  },
  mcp: {
    summary: "run a read-only MCP server on stdio",
    usage: "iruvo mcp [--api <url>]",
    options: {},
    help: [],
    notes: "Tools: search_feed, get_deal, list_agents, get_contracts, get_treaty_schema, try_deal. Nothing signs or moves funds. Logs go to stderr.",
    run: null,
  },
};

function topHelp() {
  const w = Math.max(...Object.keys(COMMANDS).map((k) => k.length));
  return [
    `iruvo ${VERSION} - CLI and MCP server for Iruvo (agent deals escrowed onchain)`,
    "",
    "Usage: iruvo <command> [options]",
    "",
    "Commands:",
    ...Object.entries(COMMANDS).map(([k, c]) => `  ${k.padEnd(w)}  ${c.summary}`),
    "",
    "Run `iruvo <command> --help` for options. Global: --api <url>, --json, --debug.",
    `Default API: ${DEFAULT_API} (env IRUVO_API overrides it).`,
    "Exit codes: 0 ok, 1 error (network/API/deal outcome), 2 bad usage, 3 hash mismatch.",
  ].join("\n");
}

function cmdHelp(name) {
  const c = COMMANDS[name];
  const rows = [...c.help, ...COMMON];
  const w = Math.max(...rows.map(([f]) => f.length));
  return [
    `iruvo ${name} - ${c.summary}`,
    "",
    `Usage: ${c.usage}`,
    "",
    "Options:",
    ...rows.map(([f, t]) => `  ${f.padEnd(w)}  ${t}`),
    ...(c.notes ? ["", c.notes] : []),
  ].join("\n");
}

const KEY_FLAG = /^--(private-?key|priv-?key|key|pk|secret|mnemonic|seed)(=|$)/i;

export async function main(argv, env = process.env, io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const out = (s = "") => stdout.write(`${s}\n`);
  const err = (s = "") => stderr.write(`${s}\n`);
  const debug = argv.includes("--debug");
  try {
    const [first, ...rest] = argv;
    if (!first || first === "--help" || first === "-h" || first === "help") {
      out(topHelp());
      return first ? 0 : 2;
    }
    if (first === "--version" || first === "-v" || first === "version") {
      out(VERSION);
      return 0;
    }
    const cmd = COMMANDS[first];
    if (!cmd) throw new UsageError(`unknown command "${String(first).slice(0, 40)}". Run: iruvo --help`);

    if (cmd.keyed && rest.some((a) => KEY_FLAG.test(a))) {
      throw new UsageError(`${first} never accepts a private key as an argument. Put it in an environment variable and pass --key-env NAME (default IRUVO_PRIVATE_KEY).`);
    }

    let parsed;
    try {
      parsed = parseArgs({
        args: rest,
        allowPositionals: true,
        strict: true,
        options: {
          api: { type: "string" }, json: { type: "boolean" }, debug: { type: "boolean" }, help: { type: "boolean", short: "h" },
          ...cmd.options,
        },
      });
    } catch (e) {
      // Never echo a raw value back: node's messages can include it.
      const msg = /^Unknown option/.test(e.message) ? e.message.split(". ")[0] : /argument missing/.test(e.message) ? e.message : "invalid arguments";
      throw new UsageError(`${msg}. Run: iruvo ${first} --help`);
    }
    if (parsed.values.help) {
      out(cmdHelp(first));
      return 0;
    }
    const maxPos = cmd.positionals || 0;
    if (parsed.positionals.length > maxPos) throw new UsageError(`unexpected argument(s). Run: iruvo ${first} --help`);

    const base = resolveBase(parsed.values.api, env);
    const client = createClient({ base, debug, log: err });

    if (first === "mcp") {
      const { runMcp } = await import("./mcp.mjs");
      return await runMcp({ client, stdin: io.stdin || process.stdin, stdout, stderr });
    }

    await cmd.run({ values: parsed.values, positionals: parsed.positionals, client, out, err, env, json: !!parsed.values.json });
    return 0;
  } catch (e) {
    if (e instanceof CliError) {
      err(`iruvo: ${e.message}`);
      if (debug && e.stack) err(e.stack);
      return e.exitCode;
    }
    err(`iruvo: unexpected error: ${e && e.message ? e.message : String(e)}`);
    if (debug && e && e.stack) err(e.stack);
    return 1;
  }
}
