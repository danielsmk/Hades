// bionic-reading.ts — citire bionică: îngroașă începutul cuvintelor.
// Sare blocurile de cod, codul inline, liniile de comandă ($ ...) și URL-urile.
// Intensitate reglabilă 0..1 (fracțiunea îngroșată din fiecare cuvânt).

export interface OptiuniBionic {
  /** 0 = nimic îngroșat, 1 = cuvântul întreg. Implicit 0.5. */
  intensitate?: number;
}

export interface SegmentBionic {
  text: string;
  ingrosat: boolean;
}

// Zone protejate: bloc cod, cod inline, linie de comandă, URL.
const ZONA_PROTEJATA =
  /(```[\s\S]*?(?:```|(?![\s\S]))|`[^`\n]+`|^[ \t]*\$[^\n]*|https?:\/\/\S+)/gm;
const CUVANT = /[\p{L}\p{M}]+/gu;

// Punctuația finală care nu face parte din URL. Paranteza închisă rămâne
// în URL doar dacă e echilibrată cu una deschisă în interiorul URL-ului.
const PUNCTUATIE_URL_FINALA = /[).,;:!?]/;
function separaPunctuatiaUrl(url: string): [string, string] {
  let sfarsit = url.length;
  while (sfarsit > 0) {
    const ch = url[sfarsit - 1];
    if (!PUNCTUATIE_URL_FINALA.test(ch)) break;
    if (ch === ")") {
      const prefix = url.slice(0, sfarsit);
      const deschise = (prefix.match(/\(/g) ?? []).length;
      const inchise = (prefix.match(/\)/g) ?? []).length;
      if (inchise <= deschise) break;
    }
    sfarsit--;
  }
  return [url.slice(0, sfarsit), url.slice(sfarsit)];
}

function valideazaIntensitate(intensitate: number): void {
  if (!(intensitate >= 0 && intensitate <= 1)) {
    throw new RangeError("intensitate-in-afara-0-1");
  }
}

function lungimeIngrosata(lungimeCuvant: number, intensitate: number): number {
  if (intensitate === 0) return 0;
  return Math.min(lungimeCuvant, Math.max(1, Math.ceil(lungimeCuvant * intensitate)));
}

function segmenteDinTextLiber(text: string, intensitate: number): SegmentBionic[] {
  const segmente: SegmentBionic[] = [];
  let ultim = 0;
  for (const m of text.matchAll(CUVANT)) {
    const start = m.index;
    if (start > ultim) segmente.push({ text: text.slice(ultim, start), ingrosat: false });
    const brut = m[0];
    // Normalizează NFC înainte de lungime/slice: semnul combinat rămâne
    // lipit de baza lui. Intrare deja NFC → identică.
    // Apoi slice pe codepoint-uri (Array.from): perechile surogate (litere
    // astrale) rămân întregi, niciodată tăiate la jumătate.
    const codepoints = Array.from(brut.normalize("NFC"));
    const n = lungimeIngrosata(codepoints.length, intensitate);
    if (n > 0) segmente.push({ text: codepoints.slice(0, n).join(""), ingrosat: true });
    if (n < codepoints.length) segmente.push({ text: codepoints.slice(n).join(""), ingrosat: false });
    ultim = start + brut.length;
  }
  if (ultim < text.length) segmente.push({ text: text.slice(ultim), ingrosat: false });
  return segmente;
}

/** Span-uri structurate; zonele protejate rămân un singur segment neîngroșat. */
export function bionicSpanuri(text: string, opt: OptiuniBionic = {}): SegmentBionic[] {
  const intensitate = opt.intensitate ?? 0.5;
  valideazaIntensitate(intensitate);
  const segmente: SegmentBionic[] = [];
  let ultim = 0;
  for (const m of text.matchAll(ZONA_PROTEJATA)) {
    const start = m.index;
    if (start > ultim) segmente.push(...segmenteDinTextLiber(text.slice(ultim, start), intensitate));
    const brut = m[0];
    if (brut.startsWith("http://") || brut.startsWith("https://")) {
      const [url, punct] = separaPunctuatiaUrl(brut);
      segmente.push({ text: url, ingrosat: false });
      if (punct) segmente.push(...segmenteDinTextLiber(punct, intensitate));
    } else {
      segmente.push({ text: brut, ingrosat: false });
    }
    ultim = start + m[0].length;
  }
  if (ultim < text.length) segmente.push(...segmenteDinTextLiber(text.slice(ultim), intensitate));

  // Comprimă segmentele adiacente cu același marcaj.
  const comprimate: SegmentBionic[] = [];
  for (const s of segmente) {
    if (s.text === "") continue;
    const anterior = comprimate[comprimate.length - 1];
    if (anterior && anterior.ingrosat === s.ingrosat) anterior.text += s.text;
    else comprimate.push({ ...s });
  }
  return comprimate;
}

/** Varianta Markdown cu **marcaj** pe începutul cuvintelor. */
export function bionicMarkdown(text: string, opt: OptiuniBionic = {}): string {
  return bionicSpanuri(text, opt)
    .map((s) => (s.ingrosat ? `**${s.text}**` : s.text))
    .join("");
}
