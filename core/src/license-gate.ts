/**
 * Gate de licență înainte de harvest — „furăm mecanismul, nu problema".
 *
 * Înainte ca pi/Bo/Cue să atingă un repo, Hades citește LICENSE +
 * headerele SPDX (mecanism tip REUSE/ScanCode, Apache-2.0, rescris
 * curat aici — fără cod copiat) și dă verdict pe card:
 *   verde  = rescriere/adaptare liberă, cu atribuire;
 *   galben = doar mecanism / clean-room, codul nu intră ca atare;
 *   roșu   = nu intră în Hades public.
 * Verdictul + sursa se lipesc de patch (`patchStamp`), ca dovada
 * licenței să existe înainte, nu după ce codul e deja în repo.
 *
 * Principii:
 * - Fail-closed: licență necunoscută, absentă sau contradictorie
 *   (LICENSE spune una, headerul SPDX alta) = roșu până verifică Lord.
 *   „Fără licență" nu înseamnă liber; înseamnă toate drepturile rezervate.
 * - Verdictul depinde de folosirea intenționată: același GPL e galben
 *   pentru mecanism rescris clean-room și roșu pentru cod copiat
 *   verbatim într-un repo public care nu e GPL.
 * - Detectorul e fingerprint pe text normalizat + SPDX-License-
 *   Identifier, nu parsare juridică. Nu e sfat legal; e poartă.
 *
 * Modul pur: fără I/O. Citirea fișierelor din repo e felia de cablare.
 */

export type LicenseVerdict = "green" | "yellow" | "red";
export type IntendedUse = "verbatim" | "mechanism";

export interface LicenseFile {
  /** Calea în repo, ex. "LICENSE", "src/foo.ts". */
  path: string;
  content: string;
}

export interface LicenseFinding {
  /** SPDX id detectat, sau "UNKNOWN" / "NONE" / "PROPRIETARY". */
  spdx: string;
  /** Unde s-a văzut: calea fișierului. */
  evidence: string;
  /** Cum s-a detectat: header SPDX sau fingerprint de text. */
  via: "spdx-header" | "license-text" | "absence";
}

export interface LicenseGateResult {
  verdict: LicenseVerdict;
  /** Chip pentru card: VERDE / GALBEN / ROȘU. */
  chip: string;
  /** O linie umană, gata de afișat. */
  line: string;
  findings: LicenseFinding[];
  /** Motivele verdictului, scurte. */
  reasons: string[];
  /** Sursa verificată (repo/URL), lipită de patch. */
  source: string;
  use: IntendedUse;
}

/** Permisive: adaptare liberă cu atribuire. */
const GREEN = new Set([
  "MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC",
  "Unlicense", "CC0-1.0", "0BSD", "Zlib",
]);
/** Copyleft slab: mecanism ok, fișierul copiat își păstrează licența. */
const WEAK_COPYLEFT = new Set(["MPL-2.0", "LGPL-2.1-only", "LGPL-3.0-only",
  "LGPL-2.1-or-later", "LGPL-3.0-or-later", "EPL-2.0"]);
/** Copyleft tare: verbatim forțează licența peste tot repo-ul public. */
const STRONG_COPYLEFT = new Set(["GPL-2.0-only", "GPL-3.0-only",
  "GPL-2.0-or-later", "GPL-3.0-or-later", "AGPL-3.0-only",
  "AGPL-3.0-or-later"]);
/** Restrictive/source-available: nu intră, nici mecanism fără decizia lui Lord. */
const RED = new Set(["BSL-1.1", "SSPL-1.0", "Elastic-2.0",
  "PROPRIETARY", "NONE", "UNKNOWN"]);

const FINGERPRINTS: Array<[string, RegExp]> = [
  ["Apache-2.0", /apache license[\s\S]{0,80}version 2\.0/i],
  ["AGPL-3.0-only", /gnu affero general public license/i],
  ["LGPL-3.0-only", /gnu lesser general public license[\s\S]{0,120}version 3/i],
  ["GPL-3.0-only", /gnu general public license[\s\S]{0,120}version 3/i],
  ["GPL-2.0-only", /gnu general public license[\s\S]{0,120}version 2/i],
  ["MPL-2.0", /mozilla public license[\s\S]{0,80}2\.0/i],
  ["BSL-1.1", /business source license/i],
  ["SSPL-1.0", /server side public license/i],
  ["Elastic-2.0", /elastic license 2\.0/i],
  ["Unlicense", /free and unencumbered software released into the public domain/i],
  ["CC0-1.0", /cc0 1\.0 universal|creative commons legal code[\s\S]{0,60}cc0/i],
  ["MIT", /permission is hereby granted, free of charge, to any person obtaining a copy/i],
  ["ISC", /permission to use, copy, modify, and(?:\/or)? distribute this software/i],
  ["BSD-3-Clause", /redistribution and use in source and binary forms[\s\S]{0,600}neither the name/i],
  ["BSD-2-Clause", /redistribution and use in source and binary forms/i],
  ["PROPRIETARY", /all rights reserved[\s\S]{0,200}(?:may not|no part|proprietary)/i],
];

const SPDX_RE = /SPDX-License-Identifier:\s*([A-Za-z0-9.+\-() ]+?)\s*(?:\*\/|-->|$)/gm;
const LICENSE_PATH_RE = /(^|\/)(LICENSE|LICENCE|COPYING|NOTICE)(\.[A-Za-z0-9]+)?$/i;

/** Detectează licențele dintr-un set de fișiere (LICENSE + headere). */
export function detectLicenses(files: LicenseFile[]): LicenseFinding[] {
  const findings: LicenseFinding[] = [];
  for (const f of files) {
    const headers = [...f.content.matchAll(SPDX_RE)];
    if (headers.length > 0) {
      for (const header of headers) {
        for (const id of header[1].split(/\s+(?:AND|OR|WITH)\s+|\s+/)) {
          const clean = id.replace(/[()]/g, "").trim();
          if (clean) findings.push({ spdx: clean, evidence: f.path, via: "spdx-header" });
        }
      }
      continue;
    }
    if (LICENSE_PATH_RE.test(f.path)) {
      const hit = FINGERPRINTS.find(([, re]) => re.test(f.content));
      findings.push(hit
        ? { spdx: hit[0], evidence: f.path, via: "license-text" }
        : { spdx: "UNKNOWN", evidence: f.path, via: "license-text" });
    }
  }
  if (findings.length === 0) {
    findings.push({ spdx: "NONE", evidence: "(niciun fișier LICENSE)", via: "absence" });
  }
  return findings;
}

function verdictFor(spdx: string, use: IntendedUse): { v: LicenseVerdict; why: string } {
  if (GREEN.has(spdx)) return { v: "green", why: `${spdx}: adaptare liberă, cu atribuire` };
  if (WEAK_COPYLEFT.has(spdx)) {
    return use === "mechanism"
      ? { v: "green", why: `${spdx}: mecanism rescris, fără fișiere copiate` }
      : { v: "yellow", why: `${spdx}: fișierul copiat își păstrează licența` };
  }
  if (STRONG_COPYLEFT.has(spdx)) {
    return use === "mechanism"
      ? { v: "yellow", why: `${spdx}: doar mecanism clean-room, zero cod copiat` }
      : { v: "red", why: `${spdx}: verbatim ar forța licența peste Hades public` };
  }
  if (RED.has(spdx)) return { v: "red", why: `${spdx}: nu intră în Hades public` };
  return { v: "red", why: `${spdx}: licență nerecunoscută, fail-closed` };
}

const RANK: Record<LicenseVerdict, number> = { green: 0, yellow: 1, red: 2 };
const CHIP: Record<LicenseVerdict, string> = {
  green: "VERDE", yellow: "GALBEN", red: "ROȘU",
};

/**
 * Verdictul gate-ului pentru o sursă și o folosire intenționată.
 * Cel mai rău verdict câștigă; contradicția LICENSE vs header = roșu.
 */
export function licenseGate(
  source: string, files: LicenseFile[], use: IntendedUse,
): LicenseGateResult {
  const findings = detectLicenses(files);
  const reasons: string[] = [];
  let verdict: LicenseVerdict = "green";
  for (const f of findings) {
    const { v, why } = verdictFor(f.spdx, use);
    reasons.push(`${why} [${f.evidence}, ${f.via}]`);
    if (RANK[v] > RANK[verdict]) verdict = v;
  }
  const ids = new Set(findings.map((f) => f.spdx));
  const fromText = findings.some((f) => f.via === "license-text");
  const fromHeader = findings.some((f) => f.via === "spdx-header");
  if (fromText && fromHeader && ids.size > 1) {
    verdict = "red";
    reasons.push("contradicție LICENSE vs header SPDX: verifică Lord înainte");
  }
  const line = verdict === "green"
    ? "Rescriere liberă, cu atribuire."
    : verdict === "yellow"
      ? "Doar mecanism clean-room; codul nu intră ca atare."
      : "Nu intră în Hades public.";
  return { verdict, chip: CHIP[verdict], line, findings, reasons, source, use };
}

/** Blocul lipit de patch: verdict + sursă + dovadă, verificabil ulterior. */
export function patchStamp(r: LicenseGateResult): string {
  const ids = [...new Set(r.findings.map((f) => f.spdx))].join(", ");
  return [
    `License-Gate: ${r.chip} (${r.verdict})`,
    `License-Source: ${r.source}`,
    `License-SPDX: ${ids}`,
    `License-Use: ${r.use}`,
    ...r.reasons.map((x) => `License-Reason: ${x}`),
  ].join("\n");
}
