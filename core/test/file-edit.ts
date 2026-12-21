// file_edit prin poartă: propunere fără scriere, CAS la execuție,
// symlink/hardlink/evadare refuzate, plafoane numite.
import { createHash } from "node:crypto";
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  executeEdit, proposeEdit, FileEditError,
  FILE_EDIT_MAX_DIFF_BYTES, FILE_EDIT_MAX_FILE_BYTES,
  type EditProposal,
} from "../src/file-edit.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log("  ok", name); }
  else { failed++; console.log("  FAIL", name); }
}
function throwsCode(name: string, code: string, fn: () => unknown) {
  try {
    fn();
    check(`${name} (nu a aruncat)`, false);
  } catch (error) {
    check(name, error instanceof FileEditError && error.code === code);
    if (!(error instanceof FileEditError && error.code === code)) {
      console.log("    primit:", error);
    }
  }
}
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

const base = mkdtempSync(join(tmpdir(), "file-edit-test-"));
const sandbox = join(base, "sandbox");
mkdirSync(join(sandbox, "sub"), { recursive: true });
const outside = join(base, "outside.txt");
writeFileSync(outside, "secret din afara sandbox-ului\n");

try {
  // ─── Edit reușit + diff corect ───
  const doc = join(sandbox, "doc.txt");
  const original = "linia 1\nlinia 2 veche\nlinia 3\nlinia 4\nlinia 5\nlinia 6\nlinia 7\n";
  writeFileSync(doc, original);
  chmodSync(doc, 0o640);
  const proposal = proposeEdit(sandbox, "doc.txt", "linia 2 veche", "linia 2 nouă");
  check("propunerea nu scrie", readFileSync(doc, "utf8") === original);
  check("path canonic", proposal.path === "doc.txt");
  check("oldHash corect", proposal.oldHash === sha256(original));
  check("newHash corect", proposal.newHash === sha256(original.replace("veche", "nouă")));
  check("digest = sha256(path\\noldHash\\nnewHash)",
    proposal.digest === sha256(`doc.txt\n${proposal.oldHash}\n${proposal.newHash}`));
  const expectedDiff = [
    "--- a/doc.txt",
    "+++ b/doc.txt",
    "@@ -1,5 +1,5 @@",
    " linia 1",
    "-linia 2 veche",
    "+linia 2 nouă",
    " linia 3",
    " linia 4",
    " linia 5",
    "",
  ].join("\n");
  check("diff unificat exact", proposal.diff === expectedDiff);
  if (proposal.diff !== expectedDiff) console.log(proposal.diff);
  const result = executeEdit(sandbox, proposal);
  check("execuția scrie conținutul nou", readFileSync(doc, "utf8") === proposal.newContent);
  check("rezultat: bytes + digest", result.bytesWritten === Buffer.byteLength(proposal.newContent)
    && result.digest === proposal.digest && result.newHash === proposal.newHash);
  check("modul fișierului păstrat (0o640)", (statSync(doc).mode & 0o777) === 0o640);
  check("niciun temp rămas", readdirSync(sandbox).every((n) => !n.includes(".hades-edit-")));
  throwsCode("a doua execuție a aceleiași propuneri = CAS_MISMATCH", "CAS_MISMATCH",
    () => executeEdit(sandbox, proposal));
  check("conținut neatins după dublă execuție refuzată",
    readFileSync(doc, "utf8") === proposal.newContent);

  // Edit în subdirector + fără newline final.
  const nested = join(sandbox, "sub", "nota.txt");
  writeFileSync(nested, "alpha\nbeta");
  const p2 = proposeEdit(sandbox, "sub/nota.txt", "beta", "gamma");
  check("diff marchează lipsa newline-ului final",
    p2.diff.includes("-beta\n\\ No newline at end of file\n+gamma\n\\ No newline at end of file\n"));
  executeEdit(sandbox, p2);
  check("edit în subdirector aplicat", readFileSync(nested, "utf8") === "alpha\ngamma");

  // Doar newline-ul final se schimbă: diff-ul trebuie să arate ceva.
  const p3 = proposeEdit(sandbox, "sub/nota.txt", "gamma", "gamma\n");
  check("diff vizibil la schimbarea newline-ului final", p3.diff.includes("-gamma") && p3.diff.includes("+gamma"));
  executeEdit(sandbox, p3);
  check("newline final adăugat", readFileSync(nested, "utf8") === "alpha\ngamma\n");

  // ─── oldText absent / ambiguu / gol / fără schimbare ───
  throwsCode("oldText absent refuzat", "OLD_TEXT_NOT_FOUND",
    () => proposeEdit(sandbox, "doc.txt", "nu există așa ceva", "x"));
  writeFileSync(join(sandbox, "dup.txt"), "unu doi unu\n");
  throwsCode("oldText ambiguu refuzat", "OLD_TEXT_AMBIGUOUS",
    () => proposeEdit(sandbox, "dup.txt", "unu", "trei"));
  writeFileSync(join(sandbox, "overlap.txt"), "aaa\n");
  throwsCode("oldText ambiguu suprapus refuzat (aa în aaa)", "OLD_TEXT_AMBIGUOUS",
    () => proposeEdit(sandbox, "overlap.txt", "aa", "b"));
  throwsCode("oldText gol refuzat", "OLD_TEXT_EMPTY",
    () => proposeEdit(sandbox, "doc.txt", "", "x"));
  throwsCode("edit fără schimbare refuzat", "NO_CHANGE",
    () => proposeEdit(sandbox, "doc.txt", "linia 1", "linia 1"));
  throwsCode("fișier inexistent refuzat", "NOT_FOUND",
    () => proposeEdit(sandbox, "lipseste.txt", "a", "b"));

  // ─── 20 scenarii CAS: conținut schimbat între propunere și execuție ───
  let casRefused = 0, casWrites = 0;
  for (let i = 0; i < 20; i++) {
    const file = join(sandbox, `cas-${i}.txt`);
    writeFileSync(file, `versiunea ${i}\nconținut stabil\n`);
    const p = proposeEdit(sandbox, `cas-${i}.txt`, "conținut stabil", `conținut aprobat ${i}`);
    const mutated = `versiunea ${i} modificată între timp\nconținut stabil\n`;
    writeFileSync(file, mutated); // alt actor scrie după propunere
    try {
      executeEdit(sandbox, p);
      casWrites++; // aprobare veche aplicată = scriere nedorită
    } catch (error) {
      if (error instanceof FileEditError && error.code === "CAS_MISMATCH") casRefused++;
      else console.log("    CAS scenariu", i, "eroare neașteptată:", error);
    }
    if (readFileSync(file, "utf8") !== mutated) casWrites++;
  }
  check(`CAS: 20/20 refuzate pe aprobare veche (refuzate=${casRefused})`, casRefused === 20);
  check(`CAS: 0 scrieri pe aprobare veche (scrieri=${casWrites})`, casWrites === 0);

  // Șters / înlocuit cu symlink între propunere și execuție.
  const gone = join(sandbox, "gone.txt");
  writeFileSync(gone, "de șters\n");
  const pGone = proposeEdit(sandbox, "gone.txt", "de șters", "înlocuit");
  unlinkSync(gone);
  throwsCode("șters între propunere și execuție refuzat", "NOT_FOUND",
    () => executeEdit(sandbox, pGone));
  check("fișierul șters nu e recreat", !existsSync(gone));

  const swapped = join(sandbox, "swapped.txt");
  writeFileSync(swapped, "original\n");
  const pSwap = proposeEdit(sandbox, "swapped.txt", "original", "aprobat");
  unlinkSync(swapped);
  symlinkSync(outside, swapped);
  throwsCode("înlocuit cu symlink între propunere și execuție refuzat", "SYMLINK",
    () => executeEdit(sandbox, pSwap));
  check("ținta symlink-ului neatinsă",
    readFileSync(outside, "utf8") === "secret din afara sandbox-ului\n");

  // ─── Symlink / hardlink / evadare ───
  symlinkSync(outside, join(sandbox, "link.txt"));
  throwsCode("symlink refuzat la propunere", "SYMLINK",
    () => proposeEdit(sandbox, "link.txt", "secret", "x"));
  symlinkSync(join(sandbox, "sub"), join(sandbox, "linkdir"));
  throwsCode("componentă director symlink refuzată", "SYMLINK",
    () => proposeEdit(sandbox, "linkdir/nota.txt", "alpha", "x"));
  writeFileSync(join(sandbox, "hard-a.txt"), "partajat\n");
  linkSync(join(sandbox, "hard-a.txt"), join(sandbox, "hard-b.txt"));
  throwsCode("hardlink refuzat la propunere", "HARDLINK",
    () => proposeEdit(sandbox, "hard-a.txt", "partajat", "x"));
  for (const escape of ["../outside.txt", "sub/../../outside.txt", "..", ".", "", "/etc/passwd", outside]) {
    throwsCode(`cale evadare refuzată: ${JSON.stringify(escape)}`, "PATH_ESCAPE",
      () => proposeEdit(sandbox, escape, "a", "b"));
  }
  const rootLink = join(base, "root-link");
  symlinkSync(sandbox, rootLink);
  throwsCode("rădăcină sandbox symlink refuzată", "SYMLINK",
    () => proposeEdit(rootLink, "doc.txt", "linia 1", "x"));
  throwsCode("rădăcină sandbox inexistentă refuzată (nu se creează)", "NOT_FOUND",
    () => proposeEdit(join(base, "nu-exista"), "doc.txt", "a", "b"));
  check("rădăcina inexistentă nu a fost creată", !existsSync(join(base, "nu-exista")));

  // ─── Digest diferă la conținut/cale diferite ───
  writeFileSync(join(sandbox, "d1.txt"), "același început\n");
  writeFileSync(join(sandbox, "d2.txt"), "același început\n");
  const pa = proposeEdit(sandbox, "d1.txt", "început", "final A");
  const pb = proposeEdit(sandbox, "d1.txt", "început", "final B");
  const pc = proposeEdit(sandbox, "d2.txt", "început", "final A");
  check("digest diferă la newContent diferit", pa.digest !== pb.digest && pa.newHash !== pb.newHash);
  check("digest diferă la cale diferită, conținut identic",
    pa.digest !== pc.digest && pa.oldHash === pc.oldHash && pa.newHash === pc.newHash);
  writeFileSync(join(sandbox, "d1.txt"), "alt început\n");
  const pd = proposeEdit(sandbox, "d1.txt", "început", "final A");
  check("digest diferă la conținut vechi diferit", pd.digest !== pa.digest && pd.oldHash !== pa.oldHash);

  // ─── Propunere alterată după aprobare ───
  writeFileSync(join(sandbox, "tamper.txt"), "curat\n");
  const pTamper = proposeEdit(sandbox, "tamper.txt", "curat", "aprobat");
  const tamperedContent: EditProposal = { ...pTamper, newContent: "neaprobat\n" };
  throwsCode("newContent alterat refuzat", "PROPOSAL_INVALID",
    () => executeEdit(sandbox, tamperedContent));
  const tamperedDigest: EditProposal = { ...pTamper, digest: "0".repeat(64) };
  throwsCode("digest alterat refuzat", "PROPOSAL_INVALID",
    () => executeEdit(sandbox, tamperedDigest));
  const tamperedPath: EditProposal = { ...pTamper, path: "../outside.txt" };
  throwsCode("cale alterată spre evadare refuzată", "PATH_ESCAPE",
    () => executeEdit(sandbox, tamperedPath));
  check("0 scrieri la propuneri alterate",
    readFileSync(join(sandbox, "tamper.txt"), "utf8") === "curat\n"
    && readFileSync(outside, "utf8") === "secret din afara sandbox-ului\n");
  executeEdit(sandbox, pTamper);
  check("propunerea nealterată încă se aplică",
    readFileSync(join(sandbox, "tamper.txt"), "utf8") === "aprobat\n");

  // ─── Plafoane ───
  writeFileSync(join(sandbox, "big.txt"), "x".repeat(FILE_EDIT_MAX_FILE_BYTES + 1));
  throwsCode(`fișier >${FILE_EDIT_MAX_FILE_BYTES} bytes refuzat`, "TOO_LARGE",
    () => proposeEdit(sandbox, "big.txt", "x", "y"));
  writeFileSync(join(sandbox, "grow.txt"), "mic\n");
  throwsCode("conținut nou peste plafon refuzat", "TOO_LARGE",
    () => proposeEdit(sandbox, "grow.txt", "mic", "y".repeat(FILE_EDIT_MAX_FILE_BYTES)));
  const longLine = "a".repeat(60 * 1024);
  writeFileSync(join(sandbox, "longline.txt"), longLine + "\n");
  throwsCode(`diff >${FILE_EDIT_MAX_DIFF_BYTES} bytes refuzat`, "DIFF_TOO_LARGE",
    () => proposeEdit(sandbox, "longline.txt", longLine, "b".repeat(60 * 1024)));

  // ─── Binar / non-UTF8 ───
  writeFileSync(join(sandbox, "bin.dat"), Buffer.from([0x61, 0x00, 0x62]));
  throwsCode("fișier cu NUL refuzat", "NON_UTF8",
    () => proposeEdit(sandbox, "bin.dat", "a", "c"));
  writeFileSync(join(sandbox, "latin.dat"), Buffer.from([0x61, 0xe9, 0x62]));
  throwsCode("fișier non-UTF8 refuzat", "NON_UTF8",
    () => proposeEdit(sandbox, "latin.dat", "a", "c"));

  // CRLF păstrat exact în afara înlocuirii.
  const crlf = join(sandbox, "crlf.txt");
  writeFileSync(crlf, "unu\r\ndoi\r\n");
  const pCrlf = proposeEdit(sandbox, "crlf.txt", "doi", "trei");
  executeEdit(sandbox, pCrlf);
  check("CRLF păstrat", readFileSync(crlf, "utf8") === "unu\r\ntrei\r\n");
} finally {
  rmSync(base, { recursive: true, force: true });
}

console.log(`file-edit: ${passed}/${passed + failed}`);
if (failed) process.exit(1);
