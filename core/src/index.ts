import { join, resolve } from "node:path";
import { MeowCore } from "./core.ts";
import { startServer, isValidPort } from "./server.ts";
import { parseEnvInt } from "./env-config.ts";

const root = resolve(import.meta.dir, "..");
const dataDir = process.env.MEOW_DATA_DIR ?? join(root, "data");

const core = new MeowCore({
  dataDir,
  sandboxDir: process.env.MEOW_SANDBOX_DIR ?? join(dataDir, "sandbox"),
  modelBaseUrl: (process.env.MEOW_MODEL_BASE_URL ?? "http://127.0.0.1:8081/v1").replace(/\/$/, ""),
  model: process.env.MEOW_MODEL ?? "heretic-9b",
  modelApiKey: process.env.MEOW_MODEL_API_KEY || undefined,
  forceMock: process.env.MEOW_FORCE_MOCK === "1",
  approvalTimeoutMs: parseEnvInt(process.env.MEOW_APPROVAL_TIMEOUT_MS, 120_000, 1),
  contextTokens: parseEnvInt(process.env.MEOW_CONTEXT_TOKENS, 8192, 1),
  budgetDaily: parseEnvInt(process.env.MEOW_BUDGET_DAILY, 200_000, 1),
  reprobeMs: parseEnvInt(process.env.MEOW_REPROBE_MS, 30_000, 0),
  piBin: process.env.MEOW_PI_BIN || undefined,
  piProvider: process.env.MEOW_PI_PROVIDER || undefined,
  piModel: process.env.MEOW_PI_MODEL || undefined,
  githubTokenFile: process.env.MEOW_GITHUB_TOKEN_FILE || undefined,
  providersFile: process.env.MEOW_PROVIDERS_FILE || undefined,
  releasesDir: process.env.MEOW_RELEASES_DIR || undefined,
  delegateTimeoutMs: parseEnvInt(process.env.MEOW_DELEGATE_TIMEOUT_MS, 300_000, 1),
  // Confinare pi: bwrap obligatoriu (refuz fără el). Auth/env doar opt-in
  // explicit — implicit pi rulează fără credențiale și fără tokenuri.
  piBwrapPath: process.env.MEOW_PI_BWRAP || undefined,
  piNodeDir: process.env.MEOW_PI_NODE_DIR || undefined,
  piAuthDirRo: process.env.MEOW_PI_AUTH_DIR_RO || undefined,
  piEnvAllowlist: process.env.MEOW_PI_ENV_ALLOWLIST
    ? process.env.MEOW_PI_ENV_ALLOWLIST.split(",").map((x) => x.trim()).filter(Boolean)
    : undefined,
});

await core.probeModel();
core.resume();
const hostname = process.env.MEOW_HOST ?? "127.0.0.1";
const portEnv = Number(process.env.MEOW_PORT ?? 8890);
const port = isValidPort(portEnv) ? portEnv : 8890;
const server = startServer(core, hostname, port);
console.log(`meow-core Hades pe http://${hostname}:${server.port} · model_mode=${core.modelMode} · data=${dataDir}`);
