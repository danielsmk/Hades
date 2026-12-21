// error-humanizer.ts — erori cunoscute → română simplă + ce nu s-a pierdut
// + un pas următor. Necunoscut = cinstit, logul rămâne separat, neatins.

export type FelEroare = "relay-jos" | "model-neîncărcat" | "permisiune" | "versiune" | "fisier-lipsa" | "necunoscută";

export interface EroareUmanizată {
  fel: FelEroare;
  cunoscută: boolean;
  titlu: string;
  explicație: string;          // română simplă, fără jargon
  ceNuSAaPierdut: string;
  pasUrmător: string;          // exact un pas
  log: string;                 // originalul, separat — nu se amestecă în explicație
}

export interface IntrareEroare {
  mesaj?: string;
  cod?: string | number;
  status?: number;
}

interface Regulă {
  fel: Exclude<FelEroare, "necunoscută">;
  tipare: RegExp[];
  titlu: string;
  explicație: string;
  pasUrmător: string;
}

const REGULI: Regulă[] = [
  {
    fel: "model-neîncărcat",
    tipare: [/model.*(not loaded|not found|loading|unavailable)/i, /no model/i, /llama.*(load|error)/i, /out of memory.*model/i, /CUDA.*out of memory/i],
    titlu: "Modelul nu e încărcat",
    explicație: "Modelul local nu a pornit sau nu mai e în memorie, deci nu are cine răspunde. Nu e o problemă cu mesajul tău.",
    pasUrmător: "Repornește modelul local (sau alege alt model) și trimite mesajul din nou.",
  },
  {
    fel: "relay-jos",
    tipare: [/relay/i, /ECONNREFUSED/i, /connection refused/i, /fetch failed/i, /network.*unreachable/i, /EHOSTUNREACH/i],
    titlu: "Legătura cu dispozitivul e căzută",
    explicație: "Nu am putut ajunge la celălalt capăt (telefon/PC). Cel mai probabil aplicația de legătură nu rulează sau dispozitivul e offline.",
    pasUrmător: "Verifică dacă dispozitivul e pornit și aplicația de legătură e deschisă, apoi încearcă din nou.",
  },
  {
    fel: "permisiune",
    tipare: [/permission denied/i, /EACCES/i, /EPERM/i, /unauthorized/i, /forbidden/i, /\b403\b/, /\b401\b/],
    titlu: "Nu am voie să fac asta",
    explicație: "Sistemul a refuzat accesul: lipsește o permisiune sau aprobarea necesară. Nimic nu a fost schimbat.",
    pasUrmător: "Acordă permisiunea cerută (sau aprobă acțiunea) și încearcă din nou.",
  },
  {
    fel: "versiune",
    tipare: [/version.*(mismatch|unsupported|too old|incompatible)/i, /unsupported version/i, /upgrade required/i, /protocol.*version/i, /\b426\b/],
    titlu: "Versiunile nu se potrivesc",
    explicație: "Cele două părți vorbesc versiuni diferite și nu se înțeleg. Datele tale nu sunt afectate.",
    pasUrmător: "Actualizează aplicația mai veche la ultima versiune și încearcă din nou.",
  },
  {
    fel: "fisier-lipsa",
    tipare: [/\bENOENT\b/i, /no such file/i],
    titlu: "Fișierul nu există",
    explicație: "Calea către fișier nu duce nicăieri: fișierul lipsește sau a fost mutat. Nu e o problemă cu mesajul tău.",
    pasUrmător: "Verifică calea fișierului (sau că fișierul mai e acolo) și încearcă din nou.",
  },
];

export function umanizeazăEroare(
  eroare: string | Error | IntrareEroare | null | undefined,
  context: { ceNuSAaPierdut?: string } = {},
): EroareUmanizată {
  let log = "";
  if (typeof eroare === "string") log = eroare;
  else if (eroare instanceof Error) log = `${eroare.name}: ${eroare.message}`;
  else if (eroare && typeof eroare === "object")
    log = [eroare.mesaj ?? "", eroare.cod !== undefined ? `cod=${eroare.cod}` : "",
           eroare.status !== undefined ? `status=${eroare.status}` : ""].filter(Boolean).join(" ");

  const păstrat = context.ceNuSAaPierdut?.trim()
    || "Mesajul și datele tale sunt păstrate; poți reîncerca fără să rescrii nimic.";

  const regulă = log ? REGULI.find((r) => r.tipare.some((t) => t.test(log))) : undefined;
  if (!regulă) {
    return {
      fel: "necunoscută", cunoscută: false,
      titlu: "Ceva nu a mers, nu știu exact ce",
      explicație: "Eroarea asta nu e dintre cele pe care le recunosc, așa că nu ghicesc cauza. Detaliul tehnic e păstrat separat, în log.",
      ceNuSAaPierdut: păstrat,
      pasUrmător: "Încearcă o dată din nou; dacă se repetă, trimite logul mai departe pentru verificare.",
      log,
    };
  }
  return {
    fel: regulă.fel, cunoscută: true,
    titlu: regulă.titlu, explicație: regulă.explicație,
    ceNuSAaPierdut: păstrat, pasUrmător: regulă.pasUrmător, log,
  };
}
