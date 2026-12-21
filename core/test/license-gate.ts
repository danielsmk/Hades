// Gate de licență: detector SPDX/fingerprint, matrice verdict,
// fail-closed pe necunoscut/absent/contradicție, stamp pe patch.
import { detectLicenses, licenseGate, patchStamp } from "../src/license-gate.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log("  ok", name); }
  else { failed++; console.log("  FAIL", name); }
}

const MIT_TEXT = "MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software...";
const APACHE_TEXT = "Apache License\n                           Version 2.0, January 2004";
const GPL3_TEXT = "GNU GENERAL PUBLIC LICENSE\n                       Version 3, 29 June 2007";
const AGPL_TEXT = "GNU AFFERO GENERAL PUBLIC LICENSE\n                       Version 3, 19 November 2007";
const MPL_TEXT = "Mozilla Public License Version 2.0\n==================================";
const BSD3_TEXT = "Redistribution and use in source and binary forms, with or without modification, are permitted provided that... Neither the name of the copyright holder...";
const BSL_TEXT = "Business Source License 1.1\n\nLicensor: Example Inc.";

// 1. Permisive = verde, ambele folosiri
let r = licenseGate("github.com/x/mit", [{ path: "LICENSE", content: MIT_TEXT }], "verbatim");
check("MIT verbatim = verde", r.verdict === "green" && r.chip === "VERDE");
r = licenseGate("github.com/x/apache", [{ path: "LICENSE", content: APACHE_TEXT }], "mechanism");
check("Apache-2.0 mechanism = verde", r.verdict === "green");
r = licenseGate("github.com/x/bsd", [{ path: "LICENSE", content: BSD3_TEXT }], "verbatim");
check("BSD-3 detectat, nu BSD-2", r.findings[0].spdx === "BSD-3-Clause" && r.verdict === "green");

// 2. Copyleft tare: galben mecanism, roșu verbatim
r = licenseGate("github.com/x/gpl", [{ path: "LICENSE", content: GPL3_TEXT }], "mechanism");
check("GPL-3 mechanism = galben", r.verdict === "yellow" && r.chip === "GALBEN");
r = licenseGate("github.com/x/gpl", [{ path: "LICENSE", content: GPL3_TEXT }], "verbatim");
check("GPL-3 verbatim = roșu", r.verdict === "red" && r.chip === "ROȘU");
r = licenseGate("github.com/x/agpl", [{ path: "COPYING", content: AGPL_TEXT }], "verbatim");
check("AGPL verbatim = roșu", r.verdict === "red" && r.findings[0].spdx === "AGPL-3.0-only");

// 3. Copyleft slab: verde mecanism, galben verbatim
r = licenseGate("github.com/x/mpl", [{ path: "LICENSE", content: MPL_TEXT }], "mechanism");
check("MPL-2.0 mechanism = verde", r.verdict === "green");
r = licenseGate("github.com/x/mpl", [{ path: "LICENSE", content: MPL_TEXT }], "verbatim");
check("MPL-2.0 verbatim = galben", r.verdict === "yellow");

// 4. Restrictiv / absent / necunoscut = roșu fail-closed
r = licenseGate("github.com/x/bsl", [{ path: "LICENSE", content: BSL_TEXT }], "mechanism");
check("BSL mechanism = roșu", r.verdict === "red");
r = licenseGate("github.com/x/none", [{ path: "README.md", content: "hello" }], "mechanism");
check("fără LICENSE = roșu (NONE)", r.verdict === "red" && r.findings[0].spdx === "NONE");
r = licenseGate("github.com/x/weird", [{ path: "LICENSE", content: "Licența noastră specială, întreabă-ne." }], "mechanism");
check("LICENSE nerecunoscut = roșu (UNKNOWN)", r.verdict === "red" && r.findings[0].spdx === "UNKNOWN");
r = licenseGate("github.com/x/empty", [], "verbatim");
check("zero fișiere = roșu", r.verdict === "red");

// 5. Header SPDX
r = licenseGate("github.com/x/hdr", [{ path: "src/a.ts", content: "// SPDX-License-Identifier: MIT\nexport {};" }], "verbatim");
check("header SPDX MIT = verde", r.verdict === "green" && r.findings[0].via === "spdx-header");
r = licenseGate("github.com/x/hdr2", [{ path: "src/a.ts", content: "/* SPDX-License-Identifier: GPL-3.0-only */" }], "verbatim");
check("header SPDX GPL verbatim = roșu", r.verdict === "red");
r = licenseGate("github.com/x/dual", [{ path: "src/a.ts", content: "// SPDX-License-Identifier: MIT OR Apache-2.0" }], "verbatim");
check("dual MIT OR Apache = verde, 2 findings", r.verdict === "green" && r.findings.length === 2);

// 6. Cel mai rău câștigă + contradicție = roșu
r = licenseGate("github.com/x/mix", [
  { path: "LICENSE", content: MIT_TEXT },
  { path: "src/a.ts", content: "// SPDX-License-Identifier: MIT" },
], "verbatim");
check("LICENSE MIT + header MIT = verde (fără contradicție)", r.verdict === "green");
r = licenseGate("github.com/x/contra", [
  { path: "LICENSE", content: MIT_TEXT },
  { path: "src/a.ts", content: "// SPDX-License-Identifier: GPL-3.0-only" },
], "mechanism");
check("contradicție LICENSE vs header = roșu", r.verdict === "red" &&
  r.reasons.some((x) => x.includes("contradicție")));

// 7. Stamp lipit de patch: verdict + sursă + SPDX + motive
r = licenseGate("github.com/x/gpl", [{ path: "LICENSE", content: GPL3_TEXT }], "mechanism");
const stamp = patchStamp(r);
check("stamp poartă chip+sursă+SPDX+use",
  stamp.includes("License-Gate: GALBEN") &&
  stamp.includes("License-Source: github.com/x/gpl") &&
  stamp.includes("License-SPDX: GPL-3.0-only") &&
  stamp.includes("License-Use: mechanism") &&
  stamp.includes("License-Reason:"));

// 8. Detector direct: LICENSE.md recunoscut, fișier oarecare ignorat
const det = detectLicenses([
  { path: "docs/LICENSE.md", content: APACHE_TEXT },
  { path: "src/b.ts", content: "export const x = 1;" },
]);
check("LICENSE.md detectat, sursa fără header ignorată",
  det.length === 1 && det[0].spdx === "Apache-2.0");

console.log(`\nlicense-gate: ${passed}/${passed + failed} PASS`);
if (failed > 0) process.exit(1);
