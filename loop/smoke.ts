#!/usr/bin/env bun
/** Smoke loop-v8: token sum, SELF slow-path, no-hook, failing hook. bun smoke.ts */
import { runSotaLoop } from "./loop-v8.ts";
import type { LoopDeps, LoopEvent, ToolDefinition } from "./loop-v8.ts";

function makeBus(events: string[]) {
  const subs = new Set<(e: LoopEvent) => void>();
  return {
    emit(e: LoopEvent) { events.push(e.type); for (const f of subs) f(e); },
    subscribe(fn: (e: LoopEvent) => void) { subs.add(fn); return () => subs.delete(fn); },
  };
}
const echoTool: ToolDefinition = {
  name: "echo", description: "echo input", readOnly: true,
  parameters: { type: "object", properties: { text: { type: "string", description: "text" } }, required: ["text"] },
};
function baseDeps(events: string[], callModel: any, extra: Partial<LoopDeps> = {}): LoopDeps {
  return {
    models: [{ name: "mock-1", callModel, charsPerToken: 4, maxContextTokens: 100_000 }],
    toolExecutor: async (tc) => ({ output: `echo:${tc.arguments.text}`, isError: false, durationMs: 1 }),
    toolRegistry: { get: (n) => (n === "echo" ? echoTool : undefined), list: () => [echoTool] },
    bus: makeBus(events) as any, cwd: "/tmp", systemPrompt: "You are mock.", maxTurns: 5, ...extra,
  };
}

// A: tool -> final_answer, SELF hook triggers slow path; tokens must SUM both calls
const evA: string[] = []; let callsA = 0; let slowCb = 0;
const depsA = baseDeps(evA, async (messages: any[], opts: any) => {
  callsA++; opts.callbacks.onToken("t ");
  if (callsA === 1) return { text: "calling", toolCalls: [{ id: "tc1", name: "echo", arguments: { text: "salut" } }],
    finishReason: "tool_calls", usage: { promptTokens: 100, completionTokens: 10, totalTokens: 110 }, rawUsage: { input_tokens: 100, output_tokens: 10 } };
  const toolMsg = messages.filter((m: any) => m.role === "tool").at(-1);
  return { text: "done", toolCalls: [{ id: "tc2", name: "final_answer", arguments: { answer: `echo said: ${toolMsg?.content}` } }],
    finishReason: "tool_calls", usage: { promptTokens: 120, completionTokens: 15, totalTokens: 135 }, rawUsage: { input_tokens: 120, output_tokens: 15 } };
}, { self: {
  assess: async (input) => ({ surprisal: 0.443, rpe: 0.122, slowPath: input.toolResultCount > 0,
    pad: { pleasure: 0.29, arousal: 0.25, dominance: 0.6, trust: 0.63 }, note: "test" }),
  onSlowPath: async () => { slowCb++; },
} });
const rA = await runSotaLoop(depsA, "spune salut prin echo");
const statesA = rA.trace.map((t) => `${t.state}(${t.event})`);
console.log(JSON.stringify({ A: { text: rA.text, stop: rA.stopReason, totalTokens: rA.totalTokens, realTokens: rA.realTokens, self: rA.self, states: statesA, slowCb } }, null, 1));
const passA = rA.stopReason === "final_answer" && rA.text.includes("echo:salut")
  && rA.totalTokens === 245            // 110+135 summed, v7 reported only 135
  && rA.realTokens?.input === 220 && rA.realTokens?.output === 25
  && statesA.some((s) => s === "SELF(slow_path)")
  && statesA.indexOf("SAVE(ok)") < statesA.findIndex((s) => s.startsWith("SELF"))
  && statesA.findIndex((s) => s.startsWith("SELF")) < statesA.indexOf("RESPOND(ok)")
  && rA.self?.slowPath === true && slowCb === 1 && evA.includes("self:slow_path");

// B: text-only, no SELF hook -> SELF still traversed as no-op
const evB: string[] = [];
const depsB = baseDeps(evB, async () => ({ text: "răspuns direct", toolCalls: [], finishReason: "stop",
  usage: { promptTokens: 50, completionTokens: 5, totalTokens: 55 } }));
const rB = await runSotaLoop(depsB, "salut");
const statesB = rB.trace.map((t) => `${t.state}(${t.event})`);
console.log(JSON.stringify({ B: { text: rB.text, stop: rB.stopReason, totalTokens: rB.totalTokens, states: statesB } }, null, 1));
const passB = rB.stopReason === "no_tool_calls" && rB.totalTokens === 55 && statesB.includes("SELF(ok)") && rB.self === undefined;

// C: SELF hook throws -> fail-open, turn still responds, self:error emitted
const evC: string[] = [];
const depsC = baseDeps(evC, async () => ({ text: "ok text", toolCalls: [], finishReason: "stop",
  usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } }),
  { self: { assess: async () => { throw new Error("boom"); } } });
const rC = await runSotaLoop(depsC, "salut");
console.log(JSON.stringify({ C: { text: rC.text, stop: rC.stopReason, events: evC.filter((e) => e.startsWith("self")) } }, null, 1));
const passC = rC.text === "ok text" && evC.includes("self:error");

console.log(passA && passB && passC ? "SMOKE PASS (3/3)" : `SMOKE FAIL A=${passA} B=${passB} C=${passC}`);
process.exit(passA && passB && passC ? 0 : 1);
