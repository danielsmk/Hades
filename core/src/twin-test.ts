// twin-test.ts — predicții ale twin-ului cu încredere și fapte folosite,
// evaluate corect/greșit; scor de fidelitate în timp (acuratețe + Brier).
// Corecțiile sunt doar propuneri — modulul nu scrie niciodată în memorie.

export interface Predictie {
  id: string;
  subiect: string;
  predictie: string;
  /** 0..1 */
  incredere: number;
  fapteFolosite: string[];
  creataLa: number; // timp injectat (ms)
}

export interface PropunereCorectie {
  tip: "propunere-corectie";
  stare: "propusa-neaplicata";
  predictieId: string;
  text: string;
  propusaLa: number;
}

export interface PunctFidelitate {
  la: number;
  evaluate: number;
  acuratete: number;
  scorBrier: number;
  /** 1 - Brier; 1 = perfect calibrat și corect. */
  fidelitate: number;
}

export interface ScorFidelitate {
  evaluate: number;
  corecte: number;
  gresite: number;
  inAsteptare: number;
  acuratete: number | null;
  scorBrier: number | null;
  fidelitate: number | null;
  eticheta: string;
}

interface Inregistrare {
  predictie: Predictie;
  evaluare?: { corect: boolean; la: number };
}

export function creeazaRegistruTwin() {
  const inregistrari = new Map<string, Inregistrare>();
  const propuneri: PropunereCorectie[] = [];

  function adauga(p: Predictie): { ok: boolean; motiv?: string } {
    if (!p.id || !p.subiect.trim() || !p.predictie.trim()) return { ok: false, motiv: "campuri-goale" };
    if (!(p.incredere >= 0 && p.incredere <= 1)) return { ok: false, motiv: "incredere-in-afara-0-1" };
    if (p.fapteFolosite.length === 0 || p.fapteFolosite.some((f) => !f.trim())) {
      return { ok: false, motiv: "fapte-folosite-lipsa" };
    }
    if (inregistrari.has(p.id)) return { ok: false, motiv: "id-duplicat" };
    inregistrari.set(p.id, { predictie: { ...p, fapteFolosite: [...p.fapteFolosite] } });
    return { ok: true };
  }

  function evalueaza(
    id: string,
    opt: { corect: boolean; la: number; corectiePropusa?: string },
  ): { ok: boolean; motiv?: string; propunere?: PropunereCorectie } {
    const rec = inregistrari.get(id);
    if (!rec) return { ok: false, motiv: "predictie-necunoscuta" };
    if (rec.evaluare) return { ok: false, motiv: "deja-evaluata" };
    // Timp ne-finit respins fără consum: predicția rămâne evaluabilă ulterior.
    if (!Number.isFinite(opt.la)) return { ok: false, motiv: "timp-invalid" };
    if (opt.la < rec.predictie.creataLa) return { ok: false, motiv: "evaluare-inainte-de-creare" };
    rec.evaluare = { corect: opt.corect, la: opt.la };
    if (!opt.corect && opt.corectiePropusa?.trim()) {
      const propunere: PropunereCorectie = {
        tip: "propunere-corectie",
        stare: "propusa-neaplicata",
        predictieId: id,
        text: opt.corectiePropusa.trim(),
        propusaLa: opt.la,
      };
      propuneri.push(propunere);
      return { ok: true, propunere };
    }
    return { ok: true };
  }

  function evaluateSortate(): Inregistrare[] {
    return [...inregistrari.values()]
      .filter((r) => r.evaluare)
      .sort((a, b) => {
        const dif = a.evaluare!.la - b.evaluare!.la;
        if (dif !== 0) return dif;
        // Tiebreaker determinist la egalitate: id-ul predicției.
        if (a.predictie.id === b.predictie.id) return 0;
        return a.predictie.id < b.predictie.id ? -1 : 1;
      });
  }

  function scorDin(recs: Inregistrare[]): { acuratete: number; scorBrier: number } {
    const corecte = recs.filter((r) => r.evaluare!.corect).length;
    const brier =
      recs.reduce((s, r) => s + (r.predictie.incredere - (r.evaluare!.corect ? 1 : 0)) ** 2, 0) /
      recs.length;
    return { acuratete: corecte / recs.length, scorBrier: brier };
  }

  function scorFidelitate(): ScorFidelitate {
    const ev = evaluateSortate();
    const inAsteptare = inregistrari.size - ev.length;
    if (ev.length === 0) {
      return {
        evaluate: 0, corecte: 0, gresite: 0, inAsteptare,
        acuratete: null, scorBrier: null, fidelitate: null,
        eticheta: "Fără predicții evaluate încă",
      };
    }
    const { acuratete, scorBrier } = scorDin(ev);
    const corecte = ev.filter((r) => r.evaluare!.corect).length;
    return {
      evaluate: ev.length,
      corecte,
      gresite: ev.length - corecte,
      inAsteptare,
      acuratete,
      scorBrier,
      fidelitate: 1 - scorBrier,
      eticheta: `Fidelitate twin: ${corecte}/${ev.length} corecte`,
    };
  }

  /** Serie în timp: scorul cumulat după fiecare evaluare, cronologic. */
  function serieFidelitate(): PunctFidelitate[] {
    const ev = evaluateSortate();
    return ev.map((rec, i) => {
      const { acuratete, scorBrier } = scorDin(ev.slice(0, i + 1));
      return {
        la: rec.evaluare!.la,
        evaluate: i + 1,
        acuratete,
        scorBrier,
        fidelitate: 1 - scorBrier,
      };
    });
  }

  function listaPropuneri(): PropunereCorectie[] {
    return propuneri.map((p) => ({ ...p }));
  }

  return { adauga, evalueaza, scorFidelitate, serieFidelitate, listaPropuneri };
}
