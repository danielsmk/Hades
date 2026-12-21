/**
 * Artefacte (spații) Hades: carduri/pagini HTML mici aur-pe-negru,
 * generate de core, salvate pe disc, listate și deschise de app într-un
 * WebView izolat, fără token. De aceea fișierul salvat e un document HTML
 * complet, autonom (CSS inline, zero resurse externe, CSP restrictiv) și
 * conținutul primit e sanitizat minimal la intrare — plasa reală rămâne
 * izolarea WebView-ului + CSP-ul din document, nu regex-urile de aici.
 *
 * Layout pe disc (ca celelalte store-uri: directorul primit e dataDir):
 *   <dataDir>/artifacts/<id>.html   documentul complet, gata de servit
 *   <dataDir>/artifacts/<id>.json   metadate {id,title,kind,created_at,size}
 * Metadatele se scriu ultimele (prezența lor = artefact comis) și se șterg
 * primele; scrierile sunt atomice (tmp + rename), ca în features/memory.
 */
import {
  closeSync, constants as fsConstants, existsSync, mkdirSync, openSync,
  readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";

export type ArtifactKind = "card" | "page" | "note";

export interface ArtifactMeta {
  id: string;
  title: string;
  kind: ArtifactKind;
  created_at: string;
  /** Mărimea documentului HTML final, în octeți UTF-8. */
  size: number;
  /** Sha256 peste title+kind+mode+bodyHtml (id determinist). Lipsește la artefactele legacy. */
  inputHash?: string;
}

export interface Artifact extends ArtifactMeta {
  /** Documentul HTML complet (aur-pe-negru), gata de WebView. */
  html: string;
}

export interface ArtifactInput {
  title: string;
  /** Fragment sau document HTML; sanitizat minimal, apoi împachetat. */
  html?: string;
  /** Markdown simplu (titluri, liste, bold/italic/code, linkuri http/https). */
  markdown?: string;
  /** Text simplu; escap-at HTML și împachetat ca paragrafe. */
  text?: string;
  kind?: ArtifactKind | string;
  /** ID determinist (12 hex) pentru creare idempotentă la reluare. */
  id?: string;
}

export const ARTIFACT_TITLE_MAX = 120;
export const ARTIFACT_HTML_MAX_BYTES = 256 * 1024;

/** Id-urile generate sunt 12 hex; orice altceva (inclusiv ../) e respins. */
const ID_RE = /^[a-f0-9]{12}$/;

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Sanitizare minimală pentru HTML primit: scoate elementele active
 * (script/iframe/object/embed/form, cu tot cu conținut), meta/base/link
 * (refresh / deturnare de bază / resurse externe), handler-ele on*,
 * srcdoc și URL-urile javascript:/vbscript:/data:text/html.
 * Un document complet e redus la conținutul <body>-ului; shell-ul
 * aur-pe-negru îl pune store-ul.
 */
export function sanitizeHtml(html: string): string {
  let out = html;
  const body = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(out);
  if (body) {
    out = body[1]!;
  } else {
    out = out
      .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, "")
      .replace(/<!doctype[^>]*>/gi, "")
      .replace(/<\/?(?:html|body)\b[^>]*>/gi, "");
  }
  for (const tag of ["script", "iframe", "object", "embed", "form"]) {
    out = out
      .replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}\\s*>`, "gi"), "")
      .replace(new RegExp(`</?${tag}\\b[^>]*/?>`, "gi"), "");
  }
  out = out.replace(/<(?:meta|base|link)\b[^>]*>/gi, "");
  out = out.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  out = out.replace(/\ssrcdoc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  const urlAttrs = "(?:href|src|action|formaction|xlink:href|poster)";
  out = out.replace(
    new RegExp(`\\b(${urlAttrs})\\s*=\\s*(["'])\\s*(?:javascript|vbscript|data\\s*:\\s*text/html)[^"']*\\2`, "gi"),
    '$1="#"',
  );
  out = out.replace(
    new RegExp(`\\b(${urlAttrs})\\s*=\\s*(?:javascript|vbscript):[^\\s>]*`, "gi"),
    '$1="#"',
  );
  return out.trim();
}

/** Inline markdown peste text deja escap-at: tag-urile puse sunt doar ale noastre. */
function inlineMd(escaped: string): string {
  return escaped
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
      '<a href="$2" rel="noopener noreferrer">$1</a>');
}

/** Markdown minimal și sigur: escape întâi, formatare după. */
export function markdownToHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let list: "ul" | "ol" | null = null;
  let para: string[] = [];
  let code: string[] | null = null;
  const flushPara = () => {
    if (para.length) out.push(`<p>${inlineMd(escapeHtml(para.join(" ")))}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (const line of lines) {
    if (code !== null) {
      if (/^```/.test(line)) {
        out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
        code = null;
      } else code.push(line);
      continue;
    }
    if (/^```/.test(line)) { flushPara(); flushList(); code = []; continue; }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    const ulItem = /^\s*[-*]\s+(.*)$/.exec(line);
    const olItem = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (heading) {
      flushPara(); flushList();
      const level = heading[1]!.length + 1; // # -> h2 (h1 e titlul artefactului)
      out.push(`<h${level}>${inlineMd(escapeHtml(heading[2]!))}</h${level}>`);
    } else if (ulItem || olItem) {
      flushPara();
      const want = ulItem ? "ul" : "ol";
      if (list !== want) { flushList(); out.push(`<${want}>`); list = want; }
      out.push(`<li>${inlineMd(escapeHtml((ulItem ?? olItem)![1]!))}</li>`);
    } else if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
      flushPara(); flushList(); out.push("<hr>");
    } else if (/^>\s?(.*)$/.test(line)) {
      flushPara(); flushList();
      out.push(`<blockquote>${inlineMd(escapeHtml(/^>\s?(.*)$/.exec(line)![1]!))}</blockquote>`);
    } else if (!line.trim()) {
      flushPara(); flushList();
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  if (code !== null) out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
  flushPara(); flushList();
  return out.join("\n");
}

/** Text simplu -> paragrafe escap-ate, linii păstrate cu <br>. */
function textToHtml(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

const SHELL_CSS = `
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 20px 18px 28px;
    background: #050505; color: #ece1c8;
    font: 16px/1.55 -apple-system, "Segoe UI", Roboto, sans-serif;
  }
  .artifact { max-width: 720px; margin: 0 auto; }
  .artifact-head { border-bottom: 1px solid #3a2f14; padding-bottom: 10px; margin-bottom: 16px; }
  .artifact-head h1 { margin: 0; font-size: 22px; line-height: 1.25; color: #d4af37; }
  .artifact-meta { margin-top: 4px; font-size: 12px; letter-spacing: .08em;
    text-transform: uppercase; color: #9a8a5f; }
  h2, h3, h4 { color: #d4af37; line-height: 1.3; }
  a { color: #e8c766; }
  code { background: #171204; border: 1px solid #3a2f14; border-radius: 4px;
    padding: 1px 5px; font-size: .92em; }
  pre { background: #0d0a02; border: 1px solid #3a2f14; border-radius: 8px;
    padding: 12px; overflow-x: auto; }
  pre code { background: none; border: none; padding: 0; }
  blockquote { margin: 12px 0; padding: 4px 14px; border-left: 3px solid #d4af37;
    color: #cfc09a; }
  hr { border: none; border-top: 1px solid #3a2f14; margin: 18px 0; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid #3a2f14; padding: 6px 10px; text-align: left; }
  th { color: #d4af37; }
  img { max-width: 100%; height: auto; border-radius: 8px; }
`;

/**
 * Documentul complet servit WebView-ului: autonom, fără resurse externe.
 * CSP: nimic nu se încarcă și niciun script nu rulează, chiar dacă a scăpat
 * ceva de sanitizare. Antetul cu titlu apare doar la text/markdown —
 * HTML-ul generat de core își are propriul design.
 */
function renderShell(meta: Omit<ArtifactMeta, "size">, bodyHtml: string, showHead: boolean): string {
  const head = showHead
    ? `<header class="artifact-head"><h1>${escapeHtml(meta.title)}</h1>` +
      `<div class="artifact-meta">${escapeHtml(meta.kind)} · ${escapeHtml(meta.created_at.slice(0, 10))}</div></header>\n`
    : "";
  return `<!DOCTYPE html>
<html lang="ro">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">
<title>${escapeHtml(meta.title)}</title>
<style>${SHELL_CSS}</style>
</head>
<body>
<main class="artifact">
${head}${bodyHtml}
</main>
</body>
</html>
`;
}

export class ArtifactsStore {
  /** Directorul artefactelor: <dataDir>/artifacts. */
  readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, "artifacts");
    mkdirSync(this.dir, { recursive: true });
  }

  /**
   * Creează un artefact din html (sanitizat) sau markdown/text (escap-at).
   * Prioritate dacă vin mai multe: html > markdown > text.
   * Aruncă Error la titlu gol, conținut lipsă/gol sau peste limita de 256KB.
   */
  create(input: ArtifactInput): ArtifactMeta {
    const title = (input.title ?? "").trim().slice(0, ARTIFACT_TITLE_MAX);
    if (!title) throw new Error("artefact fără titlu");
    const kind: ArtifactKind = isArtifactKind(input.kind) ? input.kind : "card";

    const source = input.html !== undefined ? { raw: input.html, mode: "html" as const }
      : input.markdown !== undefined ? { raw: input.markdown, mode: "markdown" as const }
      : input.text !== undefined ? { raw: input.text, mode: "text" as const }
      : null;
    if (!source || !source.raw.trim()) {
      throw new Error("artefact fără conținut (html, markdown sau text)");
    }
    if (new TextEncoder().encode(source.raw).length > ARTIFACT_HTML_MAX_BYTES) {
      throw new Error(`artefact peste limita de ${ARTIFACT_HTML_MAX_BYTES / 1024}KB`);
    }

    const bodyHtml = source.mode === "html" ? sanitizeHtml(source.raw)
      : source.mode === "markdown" ? markdownToHtml(source.raw)
      : textToHtml(source.raw);
    if (!bodyHtml.trim()) throw new Error("artefact gol după sanitizare");

    const inputHash = createHash("sha256")
      .update(JSON.stringify({ title, kind, mode: source.mode, bodyHtml }))
      .digest("hex");

    if (input.id && ID_RE.test(input.id)) {
      const existing = this.get(input.id);
      if (existing) {
        const { html: _h, ...metaOnly } = existing;
        // legacy (fără inputHash) sau alt conținut: refuz fail-closed
        if (metaOnly.inputHash !== inputHash) {
          throw new Error(`artefact-id-conflict: ${input.id}`);
        }
        return metaOnly; // reluare identică: nu dublează artefactul
      }
    }
    const meta: ArtifactMeta = {
      id: input.id && ID_RE.test(input.id)
        ? input.id
        : randomUUID().replace(/-/g, "").slice(0, 12),
      title,
      kind,
      created_at: new Date().toISOString(),
      size: 0,
      inputHash,
    };
    const document = renderShell(meta, bodyHtml, source.mode !== "html");
    meta.size = new TextEncoder().encode(document).length;
    if (meta.size > ARTIFACT_HTML_MAX_BYTES) {
      throw new Error(`artefact peste limita de ${ARTIFACT_HTML_MAX_BYTES / 1024}KB`);
    }

    const paths = this.paths(meta.id)!;
    this.writeAtomic(paths.html, document);
    this.writeAtomic(paths.meta, JSON.stringify(meta, null, 1));
    return { ...meta };
  }

  /** Metadatele tuturor artefactelor, cele mai noi primele. */
  list(): ArtifactMeta[] {
    const metas: ArtifactMeta[] = [];
    for (const file of readdirSync(this.dir)) {
      if (!file.endsWith(".json")) continue;
      const meta = this.readMeta(file.slice(0, -".json".length));
      if (meta) metas.push(meta);
    }
    return metas.sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  /** Artefactul complet (metadate + document HTML) sau null. */
  get(id: string): Artifact | null {
    const meta = this.readMeta(id);
    const paths = this.paths(id);
    if (!meta || !paths || !existsSync(paths.html)) return null;
    return { ...meta, html: readFileSync(paths.html, "utf8") };
  }

  /** Șterge artefactul; true doar dacă exista. */
  delete(id: string): boolean {
    const paths = this.paths(id);
    if (!paths || !existsSync(paths.meta)) return false;
    unlinkSync(paths.meta);
    if (existsSync(paths.html)) unlinkSync(paths.html);
    return true;
  }

  private readMeta(id: string): ArtifactMeta | null {
    const paths = this.paths(id);
    if (!paths || !existsSync(paths.meta)) return null;
    try {
      const parsed = JSON.parse(readFileSync(paths.meta, "utf8")) as Partial<ArtifactMeta>;
      if (parsed.id !== id || typeof parsed.title !== "string") return null;
      return {
        id,
        title: parsed.title,
        kind: isArtifactKind(parsed.kind) ? parsed.kind : "card",
        created_at: typeof parsed.created_at === "string" ? parsed.created_at : "",
        size: typeof parsed.size === "number" ? parsed.size : 0,
        ...(typeof parsed.inputHash === "string" && parsed.inputHash
          ? { inputHash: parsed.inputHash }
          : {}),
      };
    } catch {
      return null; // metadate corupte: artefactul nu apare, core-ul nu crapă
    }
  }

  /**
   * Căile unui artefact, sau null dacă id-ul nu e unul generat de noi.
   * Dublă gardă anti-traversal: format strict + calea rezolvată în director.
   */
  private paths(id: string): { html: string; meta: string } | null {
    if (typeof id !== "string" || !ID_RE.test(id)) return null;
    const html = resolve(this.dir, `${id}.html`);
    const meta = resolve(this.dir, `${id}.json`);
    const prefix = resolve(this.dir) + sep;
    if (!html.startsWith(prefix) || !meta.startsWith(prefix)) return null;
    return { html, meta };
  }

  private writeAtomic(path: string, content: string): void {
    const tmp = `${path}.${randomUUID()}.tmp`;
    let fd = 0;
    try {
      fd = openSync(tmp, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL, 0o600);
      writeFileSync(fd, content);
      closeSync(fd);
      fd = 0;
      renameSync(tmp, path);
    } catch (error) {
      if (fd) { try { closeSync(fd); } catch { /* deja închis */ } }
      try { unlinkSync(tmp); } catch { /* tmp nu a fost creat sau e deja mutat */ }
      throw error;
    }
  }
}

/** Type-guard pentru tipul de artefact (fail-closed pe valori necunoscute). */
export function isArtifactKind(value: unknown): value is ArtifactKind {
  return value === "card" || value === "page" || value === "note";
}
