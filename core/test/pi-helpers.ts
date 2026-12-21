#!/usr/bin/env bun
/**
 * Integrare patch-uri pi (lot paralel 2026-12-20, digest aprobat de Lord
 * sha256:399432c5…e8c20c): 11 funcții ajutătoare din 10 patch-uri.
 * 8 legate în cod existent, 3 doar exportate (isKnownApp,
 * isPiConfigFileRo, isErrorClass) — toate testate aici, fail-closed.
 */
import { isArtifactKind } from "../src/artifacts.ts";
import { isDevicePerm } from "../src/auth.ts";
import { isPiConfigFileRo } from "../src/delegate-sandbox.ts";
import { normalizeFeedTitle } from "../src/features.ts";
import { isKnownApp, knownAppNames } from "../src/intent.ts";
import { isErrorClass } from "../src/loop.ts";
import { isMemoryTier } from "../src/memory.ts";
import { isValidPort } from "../src/server.ts";
import { isValidSha256Hex } from "../src/update.ts";
import { isLoopbackHostname } from "../src/web.ts";

let passed = 0, failed = 0;
const check = (name: string, cond: boolean) => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name}`); }
};

// artifacts
check("isArtifactKind card/page/note", ["card", "page", "note"].every(isArtifactKind));
check("isArtifactKind respinge necunoscute", !isArtifactKind("video") && !isArtifactKind(null) && !isArtifactKind(3));
// auth
check("isDevicePerm permisiuni reale", ["read", "approve", "hands.execute"].every(isDevicePerm));
check("isDevicePerm respinge necunoscute", !isDevicePerm("root") && !isDevicePerm(undefined) && !isDevicePerm(["read"]));
// delegate
check("isPiConfigFileRo cele 3 fișiere", ["auth.json", "models.json", "settings.json"].every(isPiConfigFileRo));
check("isPiConfigFileRo respinge restul", !isPiConfigFileRo("mcp.json") && !isPiConfigFileRo("../auth.json") && !isPiConfigFileRo(""));
// features
check("normalizeFeedTitle trim + plafon 120",
  normalizeFeedTitle("  Salut  ") === "Salut" && normalizeFeedTitle("x".repeat(200)).length === 120);
// intent
check("isKnownApp deepseek cunoscut, necunoscut respins",
  isKnownApp("deepseek") && !isKnownApp("aplicatie-inexistenta-xyz"));
check("knownAppNames sortate și conțin deepseek",
  knownAppNames().includes("deepseek")
  && JSON.stringify(knownAppNames()) === JSON.stringify([...knownAppNames()].sort()));
// loop
check("isErrorClass clasele reale",
  ["overflow", "retryable", "fatal", "max_output_tokens"].every(isErrorClass));
check("isErrorClass respinge necunoscute", !isErrorClass("timeout") && !isErrorClass(null));
// memory
check("isMemoryTier tier-uri reale", ["internal", "confidential", "secret"].every(isMemoryTier));
check("isMemoryTier respinge necunoscute (fail-closed la load)",
  !isMemoryTier("public") && !isMemoryTier(undefined) && !isMemoryTier("SECRET"));
// server
check("isValidPort limite", isValidPort(8890) && isValidPort(1) && isValidPort(65535));
check("isValidPort respinge invalide",
  !isValidPort(0) && !isValidPort(65536) && !isValidPort(3.5) && !isValidPort(NaN) && !isValidPort("8890"));
// update
check("isValidSha256Hex 64 hex lowercase", isValidSha256Hex("a".repeat(64)) && isValidSha256Hex("0123456789abcdef".repeat(4)));
check("isValidSha256Hex respinge uppercase/scurt/necunoscut",
  !isValidSha256Hex("A".repeat(64)) && !isValidSha256Hex("abc") && !isValidSha256Hex(null));
// web
check("isLoopbackHostname localhost + subdomeniu",
  isLoopbackHostname("localhost") && isLoopbackHostname("foo.localhost") && isLoopbackHostname("LOCALHOST."));
check("isLoopbackHostname respinge gazde normale",
  !isLoopbackHostname("example.com") && !isLoopbackHostname("localhost.evil.com") && !isLoopbackHostname(""));

console.log(`\npi-helpers: ${passed}/${passed + failed}`);
if (failed) process.exit(1);
