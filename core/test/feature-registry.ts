import assert from "./assert-shim.ts";
import { FEATURES, sumarFeatures } from "../src/feature-registry.ts";

assert.equal(FEATURES.length, 33);
assert.equal(new Set(FEATURES.map((f) => f.id)).size, 33);
assert.equal(sumarFeatures().total, 33);
assert.ok(FEATURES.every((f) => f.modul.endsWith(".ts")));
console.log("feature-registry: 4/4");
