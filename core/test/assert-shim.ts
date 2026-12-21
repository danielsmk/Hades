// Assert minimal pentru teste, fără dependențe de tipurile Node.
function egalProfund(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
const assert = {
  ok(v: unknown, msg?: string): void {
    if (!v) throw new Error(msg ?? `assert.ok a picat: ${String(v)}`);
  },
  equal(a: unknown, b: unknown, msg?: string): void {
    if (!Object.is(a, b)) throw new Error(msg ?? `assert.equal: ${String(a)} !== ${String(b)}`);
  },
  deepEqual(a: unknown, b: unknown, msg?: string): void {
    if (!egalProfund(a, b)) throw new Error(msg ?? `assert.deepEqual: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
  },
  throws(fn: () => unknown, _re?: RegExp): void {
    try { fn(); } catch { return; }
    throw new Error("assert.throws: nu a aruncat");
  },
  async rejects(p: Promise<unknown> | (() => Promise<unknown>)): Promise<void> {
    try { await (typeof p === "function" ? p() : p); } catch { return; }
    throw new Error("assert.rejects: nu a respins");
  },
};
export default assert;
