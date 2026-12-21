/**
 * HTTP + PWA. Auth per device (optimizarea 1): publice sunt doar
 * GET / (PWA), GET /status.json (allowlist public-safe: stare FSM,
 * model_mode, contoare, health, versiune, approvals_count, queue_length —
 * fără text de misiune/coadă, fără last_result, fără summary-uri) și
 * POST /pair. Statusul complet e GET /status, autentificat (perm read).
 * Toate celelalte rute cer X-Hades-Token (sau Bearer);
 * caller-ul pentru tier derivă exclusiv din scope-ul tokenului —
 * parametrul ?caller= e ignorat. Mâinile cer permisiuni granulare
 * hands.read / hands.propose / hands.execute + scope local.
 */
import type { MeowCore } from "./core.ts";
import { OperationConflictError, OperationIdError } from "./core.ts";
import { ALL_PERMS, cookieOnlyAuth, isDevicePerm, tokenFromRequest, type Device, type DevicePerm } from "./auth.ts";
import { DESKTOP_PWA, ICON_SVG, MANIFEST, SERVICE_WORKER, SESSION_COOKIE } from "./desktop.ts";
import { UPDATE_APK_URL, UpdateError } from "./update.ts";
import { isValidMemoryScope } from "./memory.ts";


export function startServer(core: MeowCore, hostname: string, port: number) {
  return Bun.serve({
    hostname,
    port,
    async fetch(req) {
      const url = new URL(req.url);
      const json = (data: unknown, status = 200) =>
        new Response(JSON.stringify(data, null, 1), {
          status, headers: { "content-type": "application/json; charset=utf-8" },
        });
      const body = async <T>() => (await req.json().catch(() => null)) as T | null;

      // ─── Rute publice (tailnet) ───
      if (req.method === "GET" && url.pathname === "/") {
        return new Response(DESKTOP_PWA, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      // Mereu public-safe, chiar și cu token valid: completul e pe /status.
      if (req.method === "GET" && url.pathname === "/status.json") return json(core.statusPublic());
      if (req.method === "GET" && url.pathname === "/manifest.webmanifest") {
        return new Response(MANIFEST, { headers: { "content-type": "application/manifest+json" } });
      }
      if (req.method === "GET" && url.pathname === "/sw.js") {
        return new Response(SERVICE_WORKER, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" } });
      }
      if (req.method === "GET" && url.pathname === "/icon.svg") {
        return new Response(ICON_SVG, { headers: { "content-type": "image/svg+xml" } });
      }
      if (req.method === "POST" && url.pathname === "/logout") {
        // Șterge cookie-ul de sesiune; device-ul rămâne (revocarea e /devices/revoke).
        return new Response(JSON.stringify({ ok: true }), {
          headers: { "content-type": "application/json",
            "set-cookie": `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` },
        });
      }
      if (req.method === "POST" && url.pathname === "/pair") {
        // scope/perms din body sunt IGNORATE (compat app/PWA vechi, fără
        // eroare): privilegiile vin din metadata setată de owner la
        // generarea codului. TTL 5 min, lock 429 după 5 încercări greșite.
        const b = await body<{ code?: string; name?: string; cookie?: boolean }>();
        if (!b?.code) return json({ ok: false, error: "lipsește code" }, 400);
        const r = core.devices.pair(b.code, b.name);
        if (!r.ok) return json(r, r.status);
        if (b.cookie === true) {
          // Desktop: tokenul pleacă DOAR în cookie HttpOnly; body fără token,
          // renderer-ul nu-l vede niciodată (0 localStorage).
          const { token, ...pub } = r;
          return new Response(JSON.stringify(pub), {
            headers: { "content-type": "application/json; charset=utf-8",
              "set-cookie": `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${180 * 24 * 3600}` },
          });
        }
        return json(r);
      }

      // ─── Tot restul: token valid obligatoriu ───
      const device: Device | null = core.devices.authenticate(tokenFromRequest(req));
      if (!device) return json({ ok: false, error: "unauthorized" }, 401);
      // Mutație autentificată doar prin cookie: cere dovada same-origin.
      if (req.method !== "GET" && cookieOnlyAuth(req)
          && !req.headers.get("x-hades-client")) {
        return json({ ok: false, error: "CSRF: lipsește x-hades-client" }, 403);
      }
      const caller = device.scope; // exclusiv din token; ?caller= ignorat
      const need = (perm: DevicePerm) =>
        device.perms.includes(perm)
          ? null
          : json({ ok: false, error: `permisiune lipsă: ${perm}`, perms: device.perms }, 403);
      // Mâini: permisiune granulară + scope local (cloud nu poate primi
      // hands.* prin sanitizePerms; verificăm ambele, defense in depth).
      const needHands = (perm: DevicePerm) =>
        device.scope !== "local"
          ? json({ ok: false, error: "doar device local", perms: device.perms }, 403)
          : need(perm);
      // Scope de memorie: default global; validat înainte de orice efect.
      // Cloud nu poate cere scope non-global (legate de device, ca caller).
      const effectiveMemoryScope = (requested: string | undefined):
        { scope: string } | { error: string; status: number } => {
        const scope = requested === undefined || requested === "" ? "global" : requested;
        if (!isValidMemoryScope(scope)) return { error: "scope invalid", status: 400 };
        if (caller !== "local" && scope !== "global")
          return { error: "scope non-global cere device local", status: 403 };
        return { scope };
      };
      // Conflict de idempotență / cheie invalidă: cod + http din eroare.
      const opFail = (err: unknown) =>
        err instanceof OperationConflictError || err instanceof OperationIdError
          ? json({ ok: false, error: err.code, message: err.message }, err.http)
          : null;

      if (req.method === "GET" && url.pathname === "/status") {
        // Status complet (misiune/rezultat/aprobări): doar device local.
        // Un token cloud cu read NU vede canare din last_result/coadă.
        const denied = need("read"); if (denied) return denied;
        if (device.scope !== "local") {
          return json({ ok: false, error: "status complet doar pentru device local" }, 403);
        }
        return json(core.status());
      }

      if (req.method === "POST" && url.pathname === "/pairing-code") {
        const denied = need("admin"); if (denied) return denied;
        if (device.scope !== "local") {
          return json({ ok: false, error: "doar device local poate genera cod de pairing" }, 403);
        }
        // Owner-ul alege scope/perms pentru device-ul nou. Fără body:
        // local cu toate permisiunile (device-ul lui Lord). Scope/perms
        // invalide explicit → 400, niciodată escaladare tăcută la local.
        const b = await body<{ scope?: string; perms?: unknown }>();
        if (b?.scope !== undefined && b.scope !== "local" && b.scope !== "cloud") {
          return json({ ok: false, error: "scope invalid: local sau cloud" }, 400);
        }
        if (b?.perms !== undefined
          && (!Array.isArray(b.perms) || !b.perms.some((p) => isDevicePerm(p)))) {
          return json({ ok: false, error: `perms invalide: subset din ${ALL_PERMS.join(",")}` }, 400);
        }
        const code = core.devices.regeneratePairingCode(b?.scope, b?.perms);
        const meta = core.devices.pairingMeta();
        return json({ ok: true, code, scope: meta?.scope, perms: meta?.perms, expires_at: meta?.expires_at });
      }
      if (req.method === "GET" && url.pathname === "/devices") {
        const denied = need("admin"); if (denied) return denied;
        return json({ devices: core.devices.list() });
      }
      if (req.method === "POST" && url.pathname === "/devices/rotate") {
        const r = core.devices.rotate(device.id);
        return r.ok ? json(r) : json(r, 404);
      }
      if (req.method === "POST" && url.pathname === "/devices/revoke") {
        const b = await body<{ device_id?: string }>();
        if (!b?.device_id) return json({ ok: false, error: "lipsește device_id" }, 400);
        // Revocarea altui device cere admin + scope local; self-revoke rămâne permis.
        if (b.device_id !== device.id) {
          const denied = need("admin"); if (denied) return denied;
          if (device.scope !== "local") {
            return json({ ok: false, error: "doar device local poate revoca alte device-uri" }, 403);
          }
        }
        return core.devices.revoke(b.device_id)
          ? json({ ok: true })
          : json({ ok: false, error: "device inexistent sau deja revocat" }, 404);
      }
      if (req.method === "GET" && url.pathname === "/stream") {
        const denied = need("read"); if (denied) return denied;
        // SSE autentificat: FSM + tokeni + răspuns parțial + aprobări, live.
        const since = Number(url.searchParams.get("since") ?? 0) || 0;
        const enc = new TextEncoder();
        let unsub: (() => void) | null = null;
        let heartbeat: ReturnType<typeof setInterval> | null = null;
        let stopped = false;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const stop = () => {
              if (stopped) return;
              stopped = true;
              unsub?.();
              if (heartbeat) clearInterval(heartbeat);
              try { controller.close(); } catch { /* deja închis */ }
            };
            // Re-verifică tokenul la fiecare eveniment: device revocat/rotit
            // între timp → închide stream-ul, fail-closed.
            const stillValid = (): boolean => {
              const d = core.devices.authenticate(tokenFromRequest(req));
              return d !== null && d.id === device.id;
            };
            const send = (data: string) => {
              if (stopped) return;
              if (!stillValid()) { stop(); return; }
              try { controller.enqueue(enc.encode(data)); } catch { /* client plecat */ }
            };
            send(`event: hello\ndata: ${JSON.stringify({ seq: core.streamLastSeq })}\n\n`);
            if (stopped) return;
            unsub = core.subscribeStream((e) => {
              send(`id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
            }, since);
            heartbeat = setInterval(() => send(`: ping\n\n`), 15_000);
          },
          cancel() {
            stopped = true;
            unsub?.();
            if (heartbeat) clearInterval(heartbeat);
          },
        });
        return new Response(stream, {
          headers: {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache", connection: "keep-alive",
          },
        });
      }
      if (req.method === "POST" && url.pathname === "/device/screen") {
        // Device-ul care raportează ecranul = executorul mâinilor.
        const denied = needHands("hands.execute"); if (denied) return denied;
        const b = await body<{ package_name?: string; elements?: unknown[] }>();
        if (!Array.isArray(b?.elements)) return json({ error: "elements obligatoriu" }, 400);
        const r = core.saveDeviceScreen({
          device_id: device.id, package_name: String(b.package_name ?? "").slice(0, 120),
          captured_at: new Date().toISOString(),
          elements: (b.elements as Array<Record<string, unknown>>).map((e) => ({
            text: String(e.text ?? ""), desc: String(e.desc ?? ""),
            class_name: String(e.class_name ?? "").slice(0, 120),
            clickable: e.clickable === true, password: e.password === true,
            bounds: Array.isArray(e.bounds) && e.bounds.length === 4
              ? e.bounds.map((n) => Number(n) || 0) as [number, number, number, number]
              : [0, 0, 0, 0],
          })),
        });
        return json({ ok: true, ...r });
      }
      if (req.method === "POST" && url.pathname === "/device/apps") {
        // Inventarul real de aplicații (etichetă→pachet) raportat de app
        // la pornire/pairing: rezolvarea „deschide X” pe etichete reale,
        // nu pe ghicitul numelui de pachet.
        const denied = needHands("hands.execute"); if (denied) return denied;
        const b = await body<{ apps?: Array<{ label?: string; package_name?: string }> }>();
        if (!Array.isArray(b?.apps)) return json({ error: "apps obligatoriu" }, 400);
        const r = core.saveAppInventory(device.id, device.name,
          b.apps.map((a) => ({ label: String(a.label ?? ""),
            package_name: String(a.package_name ?? "") })));
        return json({ ok: true, ...r });
      }
      if (req.method === "GET" && url.pathname === "/device/screen") {
        const denied = needHands("hands.read"); if (denied) return denied;
        const screen = core.deviceScreen();
        return screen ? json(screen) : json({ error: "niciun ecran citit încă" }, 404);
      }
      if (req.method === "POST" && url.pathname === "/device/action") {
        const denied = needHands("hands.propose"); if (denied) return denied;
        const b = await body<{ action?: string; x?: number; y?: number;
          x2?: number; y2?: number; label?: string; recipient?: string;
          payload_text?: string; effect?: string; reason?: string; package_name?: string;
          operation_id?: string }>();
        if ((b?.action !== "tap" && b?.action !== "swipe")
            || typeof b.x !== "number" || typeof b.y !== "number") {
          return json({ error: "action tap|swipe + x,y obligatorii" }, 400);
        }
        let approval;
        try {
          approval = core.proposeDeviceAction({
            action: b.action, x: b.x, y: b.y, x2: b.x2, y2: b.y2,
            label: b.label, device_id: device.id, recipient: b.recipient,
            payload_text: b.payload_text, effect: b.effect, reason: b.reason,
            package_name: b.package_name, operation_id: b.operation_id,
          });
        } catch (err) {
          return opFail(err)
            ?? json({ error: String(err instanceof Error ? err.message : err) }, 400);
        }
        return json({ ok: true, operation_id: approval.operation_id,
          approval: { id: approval.id, text: approval.text,
            expires_at: approval.expires_at } }, 202);
      }
      if (req.method === "GET" && url.pathname === "/device/actions/pending") {
        const denied = needHands("hands.execute"); if (denied) return denied;
        return json({ actions: core.pendingDeviceActions(device.id) });
      }
      const ackMatch = url.pathname.match(/^\/device\/actions\/([\w-]+)\/ack$/);
      if (req.method === "POST" && ackMatch) {
        const denied = needHands("hands.execute"); if (denied) return denied;
        const b = await body<{ ok?: boolean; detail?: string;
          gesture_completed?: boolean; post_state_verified?: boolean;
          post_package_name?: string }>();
        // Doar device-ul destinatar (args.device_id) poate ACK-ui.
        // ACK de succes cere dovada B4 (callback gest + post-state verificat).
        const r = core.ackDeviceAction(ackMatch[1] ?? "", b?.ok === true,
          String(b?.detail ?? ""), device.id,
          { gesture_completed: b?.gesture_completed === true,
            post_state_verified: b?.post_state_verified === true,
            post_package_name: String(b?.post_package_name ?? "") });
        return r.ok ? json(r) : json({ error: r.code }, r.http);
      }
      const invMatch = url.pathname.match(/^\/device\/actions\/([\w-]+)\/invalidate$/);
      if (req.method === "POST" && invMatch) {
        const denied = needHands("hands.execute"); if (denied) return denied;
        const b = await body<{ recipient?: string; payload_text?: string;
          package_name?: string; detail?: string }>();
        const r = core.invalidateDeviceAction(invMatch[1] ?? "", b ?? {}, device.id);
        return r.ok
          ? json({ ok: true, invalidated: true,
              new_approval: { id: r.new_approval.id, text: r.new_approval.text,
                expires_at: r.new_approval.expires_at } })
          : json({ error: r.code }, r.http);
      }
      // ─── Artefacte + identitate/setări ───
      if (req.method === "GET" && url.pathname === "/artifacts") {
        const denied = need("read"); if (denied) return denied;
        return json({ artifacts: core.artifacts.list() });
      }
      const artMatch = url.pathname.match(/^\/artifacts\/([a-f0-9]{12})$/);
      if (req.method === "GET" && artMatch) {
        const denied = need("read"); if (denied) return denied;
        const art = core.artifacts.get(artMatch[1] ?? "");
        return art
          ? new Response(art.html, { headers: { "content-type": "text/html; charset=utf-8",
              "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'" } })
          : json({ error: "artefact inexistent" }, 404);
      }
      if (req.method === "POST" && url.pathname === "/artifacts") {
        const denied = need("mission"); if (denied) return denied;
        const b = await body<{ title?: string; text?: string; kind?: string }>();
        if (!b?.title?.trim() || !b?.text?.trim()) return json({ error: "title + text obligatorii" }, 400);
        try {
          const meta = core.artifacts.create({ title: b.title, markdown: b.text,
            kind: (["card", "page", "note"].includes(b.kind ?? "") ? b.kind : "card") as never });
          return json({ ok: true, artifact: meta }, 201);
        } catch (err) {
          return json({ error: String(err instanceof Error ? err.message : err) }, 400);
        }
      }
      if (req.method === "GET" && url.pathname === "/identity") {
        const denied = need("read"); if (denied) return denied;
        return json(core.identity());
      }
      if (req.method === "POST" && url.pathname === "/settings") {
        const denied = need("mission"); if (denied) return denied;
        const b = await body<{ agent_name?: string; vibe?: string;
          budget_daily?: number; default_tier?: string; operation_id?: string }>();
        let approval;
        try {
          approval = core.proposeSettings(b ?? {}, b?.operation_id);
        } catch (err) { return opFail(err) ?? json({ error: String(err) }, 400); }
        return json({ ok: true, pending_approval: true,
          operation_id: approval.operation_id,
          approval: { id: approval.id, text: approval.text, expires_at: approval.expires_at,
            ...(device.perms.includes("approve") ? { digest: approval.digest } : {}) } }, 202);
      }
      // ─── Update din aplicație (felia A v0.9): manifest + APK autentificate,
      // publicare doar prin poarta cu digest. Fără token = 401 (mai sus). ───
      const updateFail = (err: unknown) => opFail(err)
        ?? (err instanceof UpdateError
        ? json({ ok: false, error: err.code, message: err.message }, err.http)
        : json({ ok: false, error: "UPDATE_ERROR", message: String(err) }, 500));
      if (req.method === "GET" && url.pathname === "/update/manifest") {
        const denied = need("read"); if (denied) return denied;
        try {
          // verified(): hash-ul fișierului reverificat la servire.
          const { manifest } = core.updates.verified();
          return json({
            ok: true, version: manifest.version, versionCode: manifest.versionCode,
            sha256: manifest.sha256, size: manifest.size,
            changelog: manifest.changelog, published_at: manifest.published_at,
            url: UPDATE_APK_URL,
          });
        } catch (err) { return updateFail(err); }
      }
      if (req.method === "GET" && url.pathname === UPDATE_APK_URL) {
        const denied = need("read"); if (denied) return denied;
        try {
          const { manifest, bytes } = core.updates.verified();
          return new Response(bytes as BodyInit, {
            headers: {
              "content-type": "application/vnd.android.package-archive",
              "content-length": String(bytes.length),
              "content-disposition": `attachment; filename="${manifest.file}"`,
              "x-hades-sha256": manifest.sha256,
              "cache-control": "no-store",
            },
          });
        } catch (err) { return updateFail(err); }
      }
      if (req.method === "POST" && url.pathname === "/update/publish") {
        const denied = need("admin"); if (denied) return denied;
        if (device.scope !== "local") {
          return json({ ok: false, error: "FORBIDDEN",
            message: "doar device local poate propune publicarea unui update" }, 403);
        }
        const b = await body<{ version?: unknown; versionCode?: unknown;
          changelog?: unknown; file?: unknown; operation_id?: string }>();
        try {
          const { approval, candidate } = core.proposeUpdatePublish(b ?? {});
          return json({ ok: true, pending_approval: true,
            operation_id: approval.operation_id, candidate,
            approval: { id: approval.id, text: approval.text,
              expires_at: approval.expires_at,
              ...(device.perms.includes("approve") ? { digest: approval.digest } : {}) } }, 202);
        } catch (err) { return updateFail(err); }
      }
      if (req.method === "GET" && url.pathname === "/events") {
        const denied = need("read"); if (denied) return denied;
        const n = Math.min(200, Number(url.searchParams.get("n") ?? 50) || 50);
        return json(core.eventsSanitized(n));
      }
      if (req.method === "POST" && url.pathname === "/mission") {
        const denied = need("mission"); if (denied) return denied;
        const b = await body<{ text?: string; conversation_id?: string; goal_id?: string;
          operation_id?: string }>();
        const text = b?.text?.trim();
        if (!text) return json({ error: "lipsește text" }, 400);
        try {
          const r = await core.runMission(text,
            { conversation_id: b?.conversation_id ?? null, goal_id: b?.goal_id ?? null,
              operation_id: b?.operation_id });
          return json({ ok: true, ...r }, 202);
        } catch (err) {
          return opFail(err) ?? json({ error: String(err) }, 409);
        }
      }
      // ─── Felii Muse-like: conversații, goals, joburi, feed ───
      if (req.method === "GET" && url.pathname === "/conversations") {
        const denied = need("read"); if (denied) return denied;
        return json(core.features.conversations());
      }
      if (req.method === "POST" && url.pathname === "/conversations") {
        const denied = need("mission"); if (denied) return denied;
        const b = await body<{ title?: string }>();
        return json({ ok: true, conversation: core.features.createConversation(b?.title ?? "") }, 201);
      }
      if (req.method === "POST" && url.pathname === "/conversations/active") {
        const denied = need("mission"); if (denied) return denied;
        const b = await body<{ id?: string }>();
        return b?.id && core.features.setActive(b.id)
          ? json({ ok: true, active_id: b.id })
          : json({ error: "conversație inexistentă" }, 404);
      }
      if (req.method === "GET" && url.pathname === "/goals") {
        const denied = need("read"); if (denied) return denied;
        return json({ goals: core.features.goals() });
      }
      if (req.method === "POST" && url.pathname === "/goals") {
        const denied = need("mission"); if (denied) return denied;
        const b = await body<{ title?: string }>();
        if (!b?.title?.trim()) return json({ error: "lipsește title" }, 400);
        const goal = core.features.addGoal(b.title.trim());
        core.generateFeed();
        return json({ ok: true, goal }, 201);
      }
      if (req.method === "POST" && url.pathname === "/goals/close") {
        const denied = need("mission"); if (denied) return denied;
        const b = await body<{ id?: string }>();
        return b?.id && core.features.closeGoal(b.id)
          ? json({ ok: true }) : json({ error: "goal inexistent sau deja închis" }, 404);
      }
      if (req.method === "GET" && url.pathname === "/jobs") {
        const denied = need("read"); if (denied) return denied;
        return json({ jobs: core.features.jobs() });
      }
      if (req.method === "POST" && url.pathname === "/jobs") {
        const denied = need("mission"); if (denied) return denied;
        const b = await body<{ title?: string; mission_text?: string; interval_minutes?: number;
          operation_id?: string }>();
        if (!b?.title?.trim() || !b?.mission_text?.trim()) {
          return json({ error: "title + mission_text obligatorii" }, 400);
        }
        // Crearea trece prin poartă: aprobarea poartă digestul exact.
        let approval;
        try {
          approval = core.proposeJob(b.title.trim(), b.mission_text.trim(),
            Number(b.interval_minutes ?? 60), b.operation_id);
        } catch (err) { return opFail(err) ?? json({ error: String(err) }, 400); }
        return json({ ok: true, pending_approval: true,
          operation_id: approval.operation_id,
          approval: { id: approval.id, text: approval.text,
            expires_at: approval.expires_at,
            ...(device.perms.includes("approve") ? { digest: approval.digest } : {}) } }, 202);
      }
      if (req.method === "POST" && url.pathname === "/jobs/toggle") {
        const denied = need("mission"); if (denied) return denied;
        const b = await body<{ id?: string; enabled?: boolean }>();
        return b?.id && typeof b.enabled === "boolean"
            && core.features.toggleJob(b.id, b.enabled)
          ? json({ ok: true }) : json({ error: "job inexistent" }, 404);
      }
      if (req.method === "GET" && url.pathname === "/feed") {
        const denied = need("read"); if (denied) return denied;
        core.generateFeed();
        return json({ cards: core.features.feed() });
      }
      // ─── MemoryHub: API memorie comună pentru clienți ───
      const sanitizeProposal = (x: ReturnType<typeof core.memory.proposals>[number]) => ({
        ...x,
        text: x.tier === "secret" ? "[secret — conținut nestocat]"
          : x.tier === "confidential" && caller !== "local"
            ? "[withheld: propunere confidential]" : x.text,
      });
      if (req.method === "GET" && url.pathname === "/memory/manifest") {
        const denied = need("read"); if (denied) return denied;
        const sc = effectiveMemoryScope(url.searchParams.get("scope") ?? undefined);
        if ("error" in sc) return json({ ok: false, error: sc.error }, sc.status);
        const records = core.memory.all(sc.scope).filter((r) => !r.superseded_by);
        const namespaces = [...new Set(records.map((r) => r.type))].sort();
        return json({
          ok: true, service: "hades-memoryhub", contract_version: "1.0",
          format: "RMF-1", namespaces,
          capabilities: ["recall", "propose", "proposals", "feedback", "as_of", "fts5", "scope", "forget"],
          tiers: ["internal", "confidential", "secret"],
          caller, scope: sc.scope,
          device: { id: device.id, name: device.name, perms: device.perms },
          health: core.memory.health(),
          counts: {
            records: records.length,
            proposals_pending: core.memory.proposals(sc.scope).filter((x) => x.status === "pending").length,
          },
        });
      }
      if (req.method === "GET" && url.pathname === "/memory/proposals") {
        const denied = need("read"); if (denied) return denied;
        const sc = effectiveMemoryScope(url.searchParams.get("scope") ?? undefined);
        if ("error" in sc) return json({ ok: false, error: sc.error }, sc.status);
        return json({
          proposals: core.memory.proposals(sc.scope)
            .filter((x) => x.status === "pending").map(sanitizeProposal),
        });
      }
      if (req.method === "GET" && url.pathname === "/memory") {
        const denied = need("read"); if (denied) return denied;
        const sc = effectiveMemoryScope(url.searchParams.get("scope") ?? undefined);
        if ("error" in sc) return json({ ok: false, error: sc.error }, sc.status);
        return json({
          health: core.memory.health(),
          proposals: core.memory.proposals(sc.scope)
            .filter((x) => x.status === "pending").map(sanitizeProposal),
          records: core.memory.all(sc.scope)
            .filter((r) => !r.superseded_by)
            .map((r) => ({
              id: r.id, type: r.type, tier: r.tier, veracity: r.veracity,
              pinned: r.pinned, anchored: r.anchored, source: r.source,
              scope: r.scope,
              valid_at: r.valid_at, invalid_at: r.invalid_at,
              text: r.tier === "secret" ? "[tombstone secret]"
                : r.tier === "confidential" && caller !== "local"
                  ? "[withheld: memorie confidential]"
                  : r.text.slice(0, 300),
            })),
        });
      }
      if (req.method === "GET" && url.pathname === "/memory/recall") {
        const denied = need("read"); if (denied) return denied;
        const sc = effectiveMemoryScope(url.searchParams.get("scope") ?? undefined);
        if ("error" in sc) return json({ ok: false, error: sc.error }, sc.status);
        const q = url.searchParams.get("q") ?? "";
        const asOf = url.searchParams.get("as_of") ?? undefined;
        const namespace = url.searchParams.get("namespace") ?? undefined;
        const hits = core.memory.recall(q, caller, 10, Date.now(), { asOf, scope: sc.scope })
          .filter((h) => !namespace || h.type === namespace).slice(0, 5);
        return json({ query: q, caller, scope: sc.scope, namespace: namespace ?? null,
          as_of: asOf ?? null, hits });
      }
      if (req.method === "POST" && url.pathname === "/memory/propose") {
        const denied = need("propose"); if (denied) return denied;
        const b = await body<{
          text?: string; type?: string; tier?: string; confidence?: number;
          source?: string; anchored?: boolean; scope?: string; operation_id?: string;
        }>();
        if (!b?.text?.trim()) return json({ error: "lipsește text" }, 400);
        const sc = effectiveMemoryScope(b.scope);
        if ("error" in sc) return json({ ok: false, error: sc.error }, sc.status);
        // Anchored = spus explicit de Lord: doar device cu approve îl poate cere.
        // Refuz explicit înainte de proposeMemory (zero propuneri create).
        if (b.anchored === true && !device.perms.includes("approve")) {
          return json({ ok: false, error: "anchored cere perm approve" }, 403);
        }
        const tier = b.tier === "confidential" || b.tier === "secret" ? b.tier : "internal";
        const types = ["episodic", "fact", "preference", "constraint", "decision", "procedure", "gotcha"];
        const type = types.includes(b.type ?? "") ? (b.type as never) : "fact";
        let r;
        try {
          r = core.proposeMemory({
          text: b.text, type, tier,
          confidence: typeof b.confidence === "number" ? b.confidence : undefined,
          // Provenance forțat din token: clientul nu-și poate falsifica sursa.
          source: `client:${device.name} (${device.id})${b.source ? " · " + String(b.source).slice(0, 80) : ""}`,
          // Anchored deja verificat: true doar cu approve (altfel 403 mai sus).
          anchored: b.anchored === true,
          scope: sc.scope,
          operation_id: b.operation_id,
          });
        } catch (err) { return opFail(err) ?? json({ error: String(err) }, 400); }
        return json({
          ok: true, operation_id: r.approval.operation_id,
          proposal: sanitizeProposal(r.proposal),
          approval: { id: r.approval.id, expires_at: r.approval.expires_at,
            // Digestul pleacă doar spre device cu approve (app-ul lui Lord).
            ...(device.perms.includes("approve") ? { digest: r.approval.digest } : {}) },
        }, 202);
      }
      if (req.method === "POST" && url.pathname === "/memory/forget") {
        const denied = need("approve"); if (denied) return denied;
        if (caller !== "local") {
          return json({ ok: false, error: "forget cere device local" }, 403);
        }
        const b = await body<{ id?: string; scope?: string }>();
        if (!b?.id) return json({ ok: false, error: "lipsește id" }, 400);
        const sc = effectiveMemoryScope(b.scope);
        if ("error" in sc) return json({ ok: false, error: sc.error }, sc.status);
        // Scope greșit = 404 identic cu lipsa: nu dezvăluim existența în alt scope.
        return core.memory.forget(b.id, sc.scope)
          ? json({ ok: true, id: b.id, scope: sc.scope })
          : json({ ok: false, error: "NOT_FOUND" }, 404);
      }
      if (req.method === "POST" && url.pathname === "/memory/feedback") {
        const denied = need("propose"); if (denied) return denied;
        const b = await body<{ id?: string; useful?: boolean }>();
        if (!b?.id || typeof b.useful !== "boolean") {
          return json({ error: "id + useful obligatorii" }, 400);
        }
        return json({ ok: core.memory.feedback(b.id, b.useful) });
      }
      // ─── Operații idempotente: status + anulare per ID ───
      const opMatch = url.pathname.match(/^\/operations\/([\w.-]+)(\/cancel)?$/);
      if (req.method === "GET" && opMatch && !opMatch[2]) {
        const denied = need("read"); if (denied) return denied;
        const status = core.operationStatus(opMatch[1] ?? "");
        // Lipsa înregistrării = livrare incertă/unknown, nu „sigur neexecutat”.
        return status
          ? json({ ok: true, operation: status })
          : json({ ok: false, error: "NOT_FOUND", state: "unknown" }, 404);
      }
      if (req.method === "POST" && opMatch && opMatch[2]) {
        const status = core.operationStatus(opMatch[1] ?? "");
        // Anularea unei aprobări cere approve; a unei misiuni, mission.
        const denied = need(status?.kind === "approval" ? "approve" : "mission");
        if (denied) return denied;
        const r = core.cancelOperation(opMatch[1] ?? "");
        return r.ok ? json(r) : json({ ok: false, error: r.code }, r.http);
      }
      const approvalMatch = url.pathname.match(/^\/approvals\/([\w-]+)$/);
      if (req.method === "GET" && approvalMatch) {
        const denied = need("approve"); if (denied) return denied;
        const detail = core.approvalDetail(approvalMatch[1] ?? "");
        return detail ? json(detail) : json({ error: "not found" }, 404);
      }
      if (req.method === "POST" && approvalMatch) {
        const denied = need("approve"); if (denied) return denied;
        const b = await body<{ digest?: string; decision?: string }>();
        if (!b?.digest || (b.decision !== "approve" && b.decision !== "reject")) {
          return json({ error: "digest + decision (approve|reject) obligatorii" }, 400);
        }
        const r = core.decideApproval(approvalMatch[1] ?? "", b.digest, b.decision);
        return r.ok ? json(r) : json({ error: r.code }, r.http);
      }
      return json({ error: "not found" }, 404);
    },
  });
}

/** True doar pentru port TCP valid (întreg 1..65535). */
export function isValidPort(port: unknown): port is number {
  return typeof port === "number" && Number.isInteger(port)
    && port >= 1 && port <= 65535;
}
