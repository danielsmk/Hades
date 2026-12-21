// Parser pur pentru valori întregi din env: fără citire de process.env,
// fără efecte laterale — doar conversie + validare.
export function parseEnvInt(value: string | undefined, fallback: number, min: number): number {
  if (value === undefined) return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  const n = Number(trimmed);
  if (!Number.isFinite(n)) return fallback;
  const int = Math.floor(n);
  if (int > Number.MAX_SAFE_INTEGER) return fallback;
  return int >= min ? int : fallback;
}
