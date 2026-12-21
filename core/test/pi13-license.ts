import { detectLicenses, licenseGate } from "../src/license-gate.ts";
import { verifica, egal, raport } from "./harness.ts";

// 11. Două headere SPDX contradictorii în același fișier: ambele detectate
const findings = detectLicenses([{ path: "src/x.ts",
  content: "// SPDX-License-Identifier: MIT\nconst a = 1;\n// SPDX-License-Identifier: GPL-3.0-only\n" }]);
const ids = findings.map((f) => f.spdx);
verifica(ids.includes("MIT") && ids.includes("GPL-3.0-only"), `ambele headere detectate (${ids})`);
const gate = licenseGate("fixture", [{ path: "src/x.ts",
  content: "// SPDX-License-Identifier: MIT\n// SPDX-License-Identifier: GPL-3.0-only\n" }], "verbatim");
egal(gate.verdict, "red", "MIT+GPL verbatim = roșu (cel mai restrictiv)");
raport("pi13-license");
