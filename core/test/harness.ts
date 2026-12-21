// Harness assert minimal, fără dependențe: numără verificările și
// aruncă la prima cădere, ca `bun run test/<nume>.ts` să iasă cu eroare.
let numar = 0;

export function verifica(conditie: unknown, mesaj: string): void {
  numar++;
  if (!conditie) throw new Error(`Verificare căzută (#${numar}): ${mesaj}`);
}

export function egal<T>(actual: T, asteptat: T, mesaj: string): void {
  numar++;
  if (!Object.is(actual, asteptat))
    throw new Error(
      `Verificare căzută (#${numar}): ${mesaj} — așteptat ` +
      `${JSON.stringify(asteptat)}, primit ${JSON.stringify(actual)}`);
}

export function raport(nume: string): void {
  console.log(`${nume}: ${numar} verificări trecute`);
}
