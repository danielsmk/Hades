#!/usr/bin/env bun
/**
 * delegate_to_pi: tool prin poarta cu digest, pi fals (script) read-only,
 * rezultatul revine în buclă ca raport; fără aprobare nu se execută.
 */
import { chmodSync, closeSync, constants as fsConstants, existsSync, linkSync, mkdtempSync, mkdirSync, openSync, readFileSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";
import { startServer } from "../src/server.ts";
import { runConfinedPi, DELEGATE_OUTPUT_CAP_BYTES, PI_CONFIG_FILES_RO, type ConfinedPiOpts } from "../src/delegate-sandbox.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
}
const shellQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
async function runConfinedPiAt(sandboxDir: string, opts: Omit<ConfinedPiOpts, "sandboxDirFd">) {
  const sandboxDirFd = openSync(sandboxDir, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY!);
  try { return await runConfinedPi({ ...opts, sandboxDirFd }); }
  finally { closeSync(sandboxDirFd); }
}

const dataDir = mkdtempSync(join(tmpdir(), "meow-delegate-test-"));
const sandboxDir = join(dataDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });
const outsideSandbox = join(dataDir, "outside-sandbox");
mkdirSync(outsideSandbox, { recursive: true });
writeFileSync(join(outsideSandbox, "nota.txt"), "REDIRECTED_DELEGATE_NOTE");
writeFileSync(join(outsideSandbox, "secret.txt"), "DELEGATE_OUTSIDE_SECRET");

// pi fals: verifică flag-urile read-only și răspunde determinist. Rulează
// confinat (bwrap, /work RO): argumentele se raportează în stdout, pentru
// că niciun fișier din afara view-ului montat nu mai e accesibil — exact dovada.
mkdirSync(join(dataDir, "pi-bin"), { recursive: true });
writeFileSync(join(sandboxDir, "nota.txt"), "nota-din-copie");
const fakePi = join(dataDir, "pi-bin", "fake-pi.sh");
writeFileSync(fakePi, [
  "#!/bin/sh",
  'echo "args: $@" | head -c 300; echo',
  'echo "work: $(cat /work/nota.txt 2>&1)"',
  'echo "outside-sentinel: $(cat /work/secret.txt 2>&1)"',
  'echo "Raport pi fals: sub-sarcina analizată, 3 observații."',
].join("\n"));
chmodSync(fakePi, 0o755);

const core = new MeowCore({
  dataDir, sandboxDir,
  modelBaseUrl: "http://127.0.0.1:9/v1", model: "fake",
  forceMock: true, approvalTimeoutMs: 60_000,
  piBin: fakePi, piProvider: "deepseek", piModel: "deepseek-flash",
  delegateTimeoutMs: 10_000,
});
check("delegate_to_pi în tool-uri când pi e configurat",
  core.tools().some((t) => t.name === "delegate_to_pi" && !t.readOnly));

const server = startServer(core, "127.0.0.1", 0);
const base = `http://127.0.0.1:${server.port}`;
const pairCode = readFileSync(join(dataDir, "pairing-code.txt"), "utf8").trim();
const pairBody = (await (await fetch(`${base}/pair`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: pairCode, name: "lord-test", scope: "local" }),
})).json()) as any;
const auth = { "x-hades-token": pairBody.token as string,
  "content-type": "application/json" };

await fetch(`${base}/mission`, { method: "POST", headers: auth,
  body: JSON.stringify({ text: "Deleagă lui pi: analizează riscurile memoriei" }) });
await Bun.sleep(400);
const status = (await (await fetch(`${base}/status`, { headers: auth })).json()) as any;
check("delegarea așteaptă aprobare (poartă), nu rulează singură",
  status.approvals.length === 1 && status.approvals[0].tool === "delegate_to_pi",
  JSON.stringify(status.approvals));
check("pi nu a pornit înainte de aprobare (niciun raport încă)",
  !(status.last_result?.text ?? "").includes("Raport pi fals"));

const approvalId = status.approvals[0].id;
const detail = (await (await fetch(`${base}/approvals/${approvalId}`,
  { headers: auth })).json()) as any;
check("textul aprobării arată sub-sarcina exactă",
  String(detail.text).includes("analizează riscurile memoriei"));
const movedSandbox = join(dataDir, "sandbox-pinned");
renameSync(sandboxDir, movedSandbox);
symlinkSync(outsideSandbox, sandboxDir);
const decided = await fetch(`${base}/approvals/${approvalId}`, {
  method: "POST", headers: auth,
  body: JSON.stringify({ digest: detail.digest, decision: "approve" }),
});
check("aprobare cu digest acceptată", decided.ok);

let finalText = "";
for (let i = 0; i < 40; i++) {
  await Bun.sleep(250);
  const s = (await (await fetch(`${base}/status`, { headers: auth })).json()) as any;
  if (s.mission_state === "done" && s.last_result) { finalText = s.last_result.text; break; }
}
check("rezultatul lui pi a revenit în buclă ca raport",
  finalText.includes("Raport pi fals"), finalText.slice(0, 200));
check("pi pornit read-only întărit (--tools read, --no-mcp, --no-extensions, provider/model)",
  finalText.includes("--tools read") && finalText.includes("--no-session")
  && finalText.includes("--no-mcp") && finalText.includes("--no-extensions")
  && finalText.includes("--no-context-files") && finalText.includes("--no-approve")
  && finalText.includes("--provider deepseek") && finalText.includes("--model deepseek-flash"),
  finalText.slice(0, 300));
check("pi confinat a citit directorul montat la /work, raport marcat sandbox bwrap",
  finalText.includes("work: nota-din-copie") && finalText.includes("sandbox bwrap"),
  finalText.slice(0, 300));
check("M3: delegarea aprobată rămâne pe root-ul pin-uit după redirecționarea căii",
  finalText.includes("work: nota-din-copie")
  && !finalText.includes("REDIRECTED_DELEGATE_NOTE")
  && !finalText.includes("DELEGATE_OUTSIDE_SECRET"), finalText.slice(0, 400));
const events = (await (await fetch(`${base}/events?n=100`, { headers: auth })).json()) as any;
const types = events.events.map((e: any) => e.type);
check("evenimente delegate vizibile",
  types.includes("delegate:started") && types.includes("delegate:finished"),
  types.join(","));

server.stop(true);
core.close();
unlinkSync(sandboxDir);
renameSync(movedSandbox, sandboxDir);
// --- Fix Gimi 6: confinare OS dovedită (canar, mediu, plafon, refuz) --------
{
  const unitDir = mkdtempSync(join(tmpdir(), "meow-delegate-unit-"));
  const unitSandbox = join(unitDir, "work");
  mkdirSync(unitSandbox, { recursive: true });
  writeFileSync(join(unitSandbox, "inside.txt"), "continut-in-copie");
  const canaryPath = join(unitDir, "canary-secret.txt");
  writeFileSync(canaryPath, "CANAR-EXTERN-NU-TREBUIE-CITIT");
  const unitPiDir = join(unitDir, "pi-bin");
  mkdirSync(unitPiDir, { recursive: true });

  // pi fals ostil: încearcă să citească canarul extern, HOME-ul real,
  // /proc/self/environ, să scrie în /work și își dump-ează mediul.
  const hostilePi = join(unitPiDir, "hostile-pi.sh");
  writeFileSync(hostilePi, [
    "#!/bin/sh",
    'echo "inside: $(cat /work/inside.txt 2>&1)"',
    'echo "canary: $(cat "' + canaryPath + '" 2>&1)"',
    'echo "home-ls: $(ls -A "$HOME" 2>&1)"',
    'echo "proc-env: $(cat /proc/self/environ 2>&1 | head -c 80)"',
    'echo "write: $(echo x > /work/evil.txt 2>&1; echo rc=$?)"',
    "env | sort | sed 's/^/env:/'",
  ].join("\n"));
  chmodSync(hostilePi, 0o755);

  process.env.MEOW_TEST_SECRET_TOKEN = "nu-trebuie-sa-ajunga-la-pi";
  try {
    const r = await runConfinedPiAt(unitSandbox, {
      piBin: hostilePi, piArgs: ["-p", "--", "task"],
      timeoutMs: 15_000,
    });
    check("confinat: directorul montat la /work este citibil", r.stdout.includes("inside: continut-in-copie"), r.stdout.slice(0, 300));
    check("confinat: canarul extern NU poate fi citit",
      !r.stdout.includes("CANAR-EXTERN-NU-TREBUIE-CITIT") && r.stdout.includes("canary:"), r.stdout.slice(0, 300));
    check("confinat: /work read-only (scrierea eșuează)",
      !r.stdout.includes("write: rc=0") && !existsSync(join(unitSandbox, "evil.txt")), r.stdout.slice(0, 300));
    check("confinat: HOME gol tmpfs, nu HOME-ul real",
      r.stdout.includes("env:HOME=/tmp/home") && !r.stdout.includes(process.env.HOME ?? "/home/"), r.stdout.slice(0, 400));
    check("confinat: niciun token moștenit în mediu",
      !r.stdout.includes("nu-trebuie-sa-ajunga-la-pi") && !r.stdout.includes("MEOW_TEST_SECRET_TOKEN"));
    check("confinat: /proc absent (environ necitibil)",
      r.stdout.includes("proc-env:") && !r.stdout.includes("MEOW_TEST_SECRET_TOKEN"));
    check("confinat: sandbox raportat bwrap", r.sandbox === "bwrap" && r.code === 0, `code=${r.code} err=${r.stderr.slice(0, 200)}`);

    // Opt-in explicit: variabila numită trece, restul tot nu.
    process.env.MEOW_TEST_ALLOWED = "trece-explicit";
    const r2 = await runConfinedPiAt(unitSandbox, {
      piBin: hostilePi, piArgs: [], timeoutMs: 15_000,
      envAllowlist: ["MEOW_TEST_ALLOWED"],
    });
    check("confinat: envAllowlist explicit trece, tokenul tot nu",
      r2.stdout.includes("env:MEOW_TEST_ALLOWED=trece-explicit")
      && !r2.stdout.includes("nu-trebuie-sa-ajunga-la-pi"));
    delete process.env.MEOW_TEST_ALLOWED;
  } finally {
    delete process.env.MEOW_TEST_SECRET_TOKEN;
  }

  // Output excesiv: flood stdout+stderr, apoi sleep lung — plafonul
  // combinat de 64 KiB trebuie să termine procesul, nu să aștepte sleep-ul.
  const floodPi = join(unitPiDir, "flood-pi.sh");
  writeFileSync(floodPi, [
    "#!/bin/sh",
    "head -c 300000 /dev/zero | tr '\\0' 'a'",
    "head -c 300000 /dev/zero | tr '\\0' 'b' >&2",
    "sleep 30",
    'echo "nu trebuie sa ajung aici"',
  ].join("\n"));
  chmodSync(floodPi, 0o755);
  const flood = await runConfinedPiAt(unitSandbox, {
    piBin: floodPi, piArgs: [], timeoutMs: 20_000,
  });
  check("plafon: overflow marcat la >64KiB combinat", flood.overflow === true);
  check("plafon: bytes reținuți ≤ 64 KiB",
    flood.outputBytes <= DELEGATE_OUTPUT_CAP_BYTES
    && Buffer.byteLength(flood.stdout) + Buffer.byteLength(flood.stderr) <= DELEGATE_OUTPUT_CAP_BYTES,
    `(bytes=${flood.outputBytes})`);
  check("plafon: proces terminat la depășire, nu după sleep",
    flood.durationMs < 10_000 && !flood.stdout.includes("nu trebuie sa ajung aici"),
    `(dur=${flood.durationMs}ms)`);

  // Timeout: proces tăcut și lung e terminat la termen.
  const sleepPi = join(unitPiDir, "sleep-pi.sh");
  writeFileSync(sleepPi, "#!/bin/sh\nsleep 30\n");
  chmodSync(sleepPi, 0o755);
  const timed = await runConfinedPiAt(unitSandbox, {
    piBin: sleepPi, piArgs: [], timeoutMs: 800,
  });
  check("timeout: proces terminat la termen", timed.timedOut === true && timed.durationMs < 10_000,
    `(dur=${timed.durationMs}ms)`);

  // Fără bwrap: refuz explicit, pi nu pornește deloc (niciun marker).
  const markerPi = join(unitPiDir, "marker-pi.sh");
  writeFileSync(markerPi, "#!/bin/sh\necho a-rulat > /tmp/meow-marker-trebuie-absent\necho ran\n");
  chmodSync(markerPi, 0o755);
  let refused = "";
  try {
    await runConfinedPiAt(unitSandbox, {
      piBin: markerPi, piArgs: [], timeoutMs: 5_000,
      bwrapPath: "/nonexistent/bwrap",
    });
  } catch (e) {
    refused = e instanceof Error ? e.message : String(e);
  }
  check("fără bwrap: delegarea refuzată explicit (fără fallback liber)",
    /refuzat/.test(refused) && /bwrap/.test(refused), refused);

  // O versiune bwrap fără suport pentru descriptor bind trebuie să fie refuzată
  // la proba de capabilitate, înainte să pornească pi.
  const incompatibleBwrap = join(unitPiDir, "bwrap-without-ro-bind-fd.sh");
  writeFileSync(incompatibleBwrap, [
    "#!/bin/sh",
    'for arg do [ "$arg" != "--ro-bind-fd" ] || { echo "unknown option --ro-bind-fd" >&2; exit 2; }; done',
    "exec /bin/false",
  ].join("\n"));
  chmodSync(incompatibleBwrap, 0o755);
  let incompatibleError = "";
  try {
    await runConfinedPiAt(unitSandbox, {
      piBin: markerPi, piArgs: [], timeoutMs: 5_000, bwrapPath: incompatibleBwrap,
    });
  } catch (e) { incompatibleError = e instanceof Error ? e.message : String(e); }
  check("M3: bwrap fără --ro-bind-fd este refuzat înainte de delegare",
    /refuzat/.test(incompatibleError) && /--ro-bind-fd/.test(incompatibleError)
    && /unknown option/.test(incompatibleError), incompatibleError);

  // Wrapperul schimbă calea configurată chiar înainte de exec-ul bwrap real.
  // Descriptorul transmis rămâne legat de directorul original pentru /work.
  const actualBwrap = Bun.which("bwrap");
  if (!actualBwrap) throw new Error("testul M3 cere bwrap instalat");
  const mountRaceRoot = join(unitDir, "mount-race-work");
  const mountRaceMoved = join(unitDir, "mount-race-work-pinned");
  const mountRaceOutside = join(unitDir, "mount-race-outside");
  mkdirSync(mountRaceRoot, { recursive: true, mode: 0o700 });
  mkdirSync(mountRaceOutside, { recursive: true, mode: 0o700 });
  writeFileSync(join(mountRaceRoot, "inside.txt"), "FD_MOUNT_ORIGINAL");
  writeFileSync(join(mountRaceOutside, "inside.txt"), "FD_MOUNT_REDIRECTED");
  const mountRacePi = join(unitPiDir, "mount-race-pi.sh");
  writeFileSync(mountRacePi, "#!/bin/sh\ncat /work/inside.txt\n");
  chmodSync(mountRacePi, 0o755);
  const swappingBwrap = join(unitPiDir, "bwrap-swap-work-path.sh");
  writeFileSync(swappingBwrap, [
    "#!/bin/sh",
    "set -e",
    'case " $* " in',
    '  *" --chdir /work "*)',
    '    case " $* " in',
    '      *" --ro-bind-fd 3 /work "*) ;;',
    '      *) echo "missing --ro-bind-fd 3 /work" >&2; exit 98 ;;',
    "    esac",
    `    /usr/bin/mv ${shellQuote(mountRaceRoot)} ${shellQuote(mountRaceMoved)}`,
    `    /usr/bin/ln -s ${shellQuote(mountRaceOutside)} ${shellQuote(mountRaceRoot)}`,
    "  ;;",
    "esac",
    `exec ${shellQuote(actualBwrap)} "$@"`,
  ].join("\n"));
  chmodSync(swappingBwrap, 0o755);
  const mountRaceResult = await runConfinedPiAt(mountRaceRoot, {
    piBin: mountRacePi, piArgs: [], timeoutMs: 10_000, bwrapPath: swappingBwrap,
  });
  check("M3: schimbarea căii chiar înainte de montare nu redirecționează descriptorul /work",
    mountRaceResult.code === 0 && mountRaceResult.stdout.includes("FD_MOUNT_ORIGINAL")
    && !mountRaceResult.stdout.includes("FD_MOUNT_REDIRECTED")
    && readFileSync(join(mountRaceMoved, "inside.txt"), "utf8") === "FD_MOUNT_ORIGINAL"
    && existsSync(mountRaceRoot), mountRaceResult.stderr || mountRaceResult.stdout);

  const hardlinkRoot = join(unitDir, "hardlink-work");
  const externalHardlinkFile = join(unitDir, "external-hardlink-canary.txt");
  const hardlinkInside = join(hardlinkRoot, "leak.txt");
  const externalHardlinkCanary = "EXTERNAL_HARDLINK_CANARY_MUST_NEVER_REACH_PI";
  mkdirSync(hardlinkRoot, { recursive: true, mode: 0o700 });
  writeFileSync(externalHardlinkFile, externalHardlinkCanary);
  linkSync(externalHardlinkFile, hardlinkInside);
  const hardlinkPi = join(unitPiDir, "hardlink-pi.sh");
  writeFileSync(hardlinkPi, "#!/bin/sh\ncat /work/leak.txt\n");
  chmodSync(hardlinkPi, 0o755);
  let hardlinkError = "";
  let hardlinkPiOutput = "";
  try {
    const result = await runConfinedPiAt(hardlinkRoot, {
      piBin: hardlinkPi, piArgs: [], timeoutMs: 10_000, bwrapPath: actualBwrap,
    });
    hardlinkPiOutput = result.stdout;
  } catch (e) { hardlinkError = e instanceof Error ? e.message : String(e); }
  check("M3: delegarea refuză hardlink-ul și canarul extern nu ajunge la Pi",
    /hardlink/.test(hardlinkError)
    && !hardlinkPiOutput.includes(externalHardlinkCanary)
    && !hardlinkError.includes(externalHardlinkCanary), hardlinkError || hardlinkPiOutput);

  const sharedWritableRoot = join(unitDir, "shared-writable-work");
  mkdirSync(sharedWritableRoot, { recursive: true, mode: 0o700 });
  chmodSync(sharedWritableRoot, 0o770);
  const sharedOutside = join(unitDir, "shared-outside-secret.txt");
  const sharedInjectedLink = join(sharedWritableRoot, "late-hardlink.txt");
  const sharedWrapperMarker = join(unitDir, "late-hardlink-wrapper-ran");
  const lateHardlinkWrapper = join(unitPiDir, "bwrap-late-hardlink.sh");
  writeFileSync(sharedOutside, "LATE_EXTERNAL_HARDLINK_CANARY");
  writeFileSync(lateHardlinkWrapper, [
    "#!/bin/sh",
    'case " $* " in',
    '  *" --chdir /work "*)',
    `    /usr/bin/ln ${shellQuote(sharedOutside)} ${shellQuote(sharedInjectedLink)}`,
    `    /usr/bin/touch ${shellQuote(sharedWrapperMarker)}`,
    "  ;;",
    "esac",
    `exec ${shellQuote(actualBwrap)} "$@"`,
  ].join("\n"));
  chmodSync(lateHardlinkWrapper, 0o755);
  let sharedWritableError = "";
  let sharedWritableOutput = "";
  try {
    const result = await runConfinedPiAt(sharedWritableRoot, {
      piBin: hardlinkPi, piArgs: [], timeoutMs: 10_000, bwrapPath: lateHardlinkWrapper,
    });
    sharedWritableOutput = result.stdout;
  } catch (e) { sharedWritableError = e instanceof Error ? e.message : String(e); }
  check("M3: hardlink-ul pregătit la lansare e oprit prin refuzul directorului modificabil",
    /modificabil/.test(sharedWritableError) && sharedWritableOutput === ""
    && !existsSync(sharedInjectedLink) && !existsSync(sharedWrapperMarker),
    sharedWritableError || sharedWritableOutput);
}

{
  const unitDir = mkdtempSync(join(tmpdir(), "meow-delegate-cfg-"));
  const unitSandbox = join(unitDir, "work");
  mkdirSync(unitSandbox, { recursive: true });
  const unitPiDir = join(unitDir, "pi-bin");
  mkdirSync(unitPiDir, { recursive: true });
  const canaryPath = join(unitDir, "canary-secret.txt");
  writeFileSync(canaryPath, "CANAR-EXTERN-NU-TREBUIE-CITIT");
  // Opt-in config RO (alegerea lui Lord): doar fișierele minime montate,
  // restul directorului de config (sesiuni/mcp/canare) nu există în sandbox.
  const cfgDir = join(unitDir, "pi-config");
  mkdirSync(join(cfgDir, "sessions"), { recursive: true });
  writeFileSync(join(cfgDir, "auth.json"), '{"fake":"auth"}');
  writeFileSync(join(cfgDir, "models.json"), '{"fake":"models"}');
  writeFileSync(join(cfgDir, "settings.json"), '{"fake":"settings"}');
  writeFileSync(join(cfgDir, "mcp.json"), "CANAR-MCP-NU-TREBUIE-CITIT");
  writeFileSync(join(cfgDir, "sessions", "s.jsonl"), "CANAR-SESIUNE-NU-TREBUIE-CITIT");
  const cfgPi = join(unitPiDir, "cfg-pi.sh");
  writeFileSync(cfgPi, [
    "#!/bin/sh",
    'echo "agent-ls: $(ls -A "$HOME/.pi/agent" 2>&1 | sort)"',
    'echo "auth: $(cat "$HOME/.pi/agent/auth.json" 2>&1)"',
    'echo "mcp: $(cat "$HOME/.pi/agent/mcp.json" 2>&1)"',
    'echo "sess: $(cat "$HOME/.pi/agent/sessions/s.jsonl" 2>&1)"',
    'echo "write-auth: $(echo x > "$HOME/.pi/agent/auth.json" 2>&1; echo rc=$?)"',
    'echo "canary: $(cat "' + canaryPath + '" 2>&1)"',
  ].join("\n"));
  chmodSync(cfgPi, 0o755);
  const rc = await runConfinedPiAt(unitSandbox, {
    piBin: cfgPi, piArgs: [], timeoutMs: 15_000,
    authDirRo: cfgDir,
  });
  check("config RO: doar fișierele minime montate (" + PI_CONFIG_FILES_RO.join("+") + ")",
    rc.configFilesRo.join(",") === PI_CONFIG_FILES_RO.join(",")
    && rc.stdout.includes("agent-ls: auth.json\nmodels.json\nsettings.json"), rc.stdout.slice(0, 300));
  check("config RO: auth citibil de pi (scopul opt-in-ului)",
    rc.stdout.includes('auth: {"fake":"auth"}'), rc.stdout.slice(0, 300));
  check("config RO: mcp.json + sesiuni NU există în sandbox",
    !rc.stdout.includes("CANAR-MCP") && !rc.stdout.includes("CANAR-SESIUNE"), rc.stdout.slice(0, 300));
  check("config RO: scrierea în auth.json eșuează (read-only)",
    !rc.stdout.includes("write-auth: rc=0")
    && readFileSync(join(cfgDir, "auth.json"), "utf8") === '{"fake":"auth"}', rc.stdout.slice(0, 300));
  check("config RO: canarul extern tot necitibil",
    !rc.stdout.includes("CANAR-EXTERN-NU-TREBUIE-CITIT"), rc.stdout.slice(0, 300));
  // Opt-in fără auth.json = refuz explicit, nu delegare fără credențiale tăcută.
  const emptyCfg = join(unitDir, "pi-config-gol");
  mkdirSync(emptyCfg, { recursive: true });
  let refusedCfg = "";
  try {
    await runConfinedPiAt(unitSandbox, { piBin: cfgPi, piArgs: [],
      timeoutMs: 5_000, authDirRo: emptyCfg });
  } catch (e) { refusedCfg = e instanceof Error ? e.message : String(e); }
  check("config RO: opt-in fără auth.json refuzat explicit",
    /auth\.json lipsește/.test(refusedCfg), refusedCfg);
}

console.log(failed ? `DELEGATE FAIL (${passed} ok, ${failed} eșuate)` : `DELEGATE PASS (${passed}/${passed})`);
process.exit(failed ? 1 : 0);
