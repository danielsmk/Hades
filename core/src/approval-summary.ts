/**
 * Rezumat uman scurt pentru aprobare, afișat în chat/notificare.
 * Textul exact aprobat (cu detalii tehnice) rămâne în cardul de aprobare
 * și în digest — aici doar suprafața principală, fără jargon brut.
 * Bug S20 21:04: „aprobare cerută: delegate_to_pi (sandbox bwrap …)”.
 */
export function approvalHumanSummary(tool: string, text?: string): string {
  switch (tool) {
    case "delegate_to_pi":
      return "Delegare la pi pentru analiză — aprobă o dată";
    case "write_file":
      return "Scriere de fișier — aprobă o dată";
    case "web_search":
      return "Căutare pe web — aprobă o dată";
    case "web_fetch":
      return "Citire pagină web — aprobă o dată";
    case "github_search":
      return "Căutare pe GitHub — aprobă o dată";
    case "create_artifact":
      return "Creare artefact — aprobă o dată";
    case "memory_proposal":
      return "Propunere de memorie — aprobă o dată";
    case "settings_update":
      return "Schimbare de setări — aprobă o dată";
    case "update_publish":
      return "Publicare versiune nouă — aprobă o dată";
    case "hands_action":
      return "Acțiune pe telefon — aprobă o dată";
    default:
      break;
  }
  // Doar prima linie (inclusiv separatoarele Unicode), fără caractere de control.
  const first = (text ?? "").split(/\r|\n|\u2028|\u2029/)[0]?.replace(CONTROL_CHARS, "").trim() ?? "";
  if (!first || containsRawTech(first) || containsSecretLike(first)) return "Aprobare necesară — aprobă o dată";
  return first.slice(0, 120);
}

/** Caractere de control (sub 0x20 și 0x7f) scoase din rezumat. */
const CONTROL_CHARS = new RegExp("[\\u0000-\\u001f\\u007f]", "g");

/** Secret/IP în prima linie → rezumat generic, ca să nu se scurgă în chat. */
const SECRET_PATTERNS: RegExp[] = [
  /sk-[A-Za-z0-9_-]{8,}/,
  /ghp_[A-Za-z0-9]{8,}/,
  /Bearer\s+\S{8,}/,
  /\b\d{1,3}(\.\d{1,3}){3}\b/,
];

export function containsSecretLike(s: string): boolean {
  return SECRET_PATTERNS.some((re) => re.test(s));
}

export function containsRawTech(s: string): boolean {
  const raw = [
    "bwrap", "--no-mcp", "--no-extensions", "≤64KiB", "64KiB",
    "auth.json", "models.json", "settings.json", "delegate_to_pi",
    "sandbox", "/work",
  ];
  return raw.some((r) => s.includes(r));
}
