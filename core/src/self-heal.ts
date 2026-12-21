// self-heal.ts — auto-vindecare mărginită: whitelist de servicii, o singură
// repornire + health check injectat. A doua cădere = stop + decizie Lord.
// Nu repornește niciodată joburi, misiuni sau mesaje. Fail-closed la erori.

export type TipEntitate = "serviciu" | "job" | "misiune" | "mesaj" | string;

export interface EvenimentCadere {
  nume: string;
  tip: TipEntitate;
  la: number; // timp injectat (ms)
}

export interface DependenteSelfHeal {
  reporneste: (nume: string) => boolean | Promise<boolean>;
  verificaSanatate: (nume: string) => boolean | Promise<boolean>;
}

export interface ConfigSelfHeal {
  serviciiPermise: string[];
}

export type StareSelfHeal =
  | "repornit-si-sanatos"
  | "respins"
  | "oprit-decizie-lord";

export interface RezultatSelfHeal {
  stare: StareSelfHeal;
  eticheta: string;
  motiv?: string;
  nume: string;
  reporniriEfectuate: number;
}

const TIPURI_INTERZISE = new Set(["job", "misiune", "mesaj"]);

export function creeazaAutoVindecare(config: ConfigSelfHeal, deps: DependenteSelfHeal) {
  const permise = new Set(config.serviciiPermise);
  const reporniri = new Map<string, number>();
  const inCurs = new Set<string>();
  const opriti = new Set<string>();

  async function gestioneazaCadere(ev: EvenimentCadere): Promise<RezultatSelfHeal> {
    const efectuate = reporniri.get(ev.nume) ?? 0;
    const respins = (motiv: string): RezultatSelfHeal => ({
      stare: "respins",
      eticheta: "Respins — nu se repornește",
      motiv,
      nume: ev.nume,
      reporniriEfectuate: efectuate,
    });
    const oprit = (motiv: string): RezultatSelfHeal => ({
      stare: "oprit-decizie-lord",
      eticheta: "Oprit — decizia lui Lord",
      motiv,
      nume: ev.nume,
      reporniriEfectuate: reporniri.get(ev.nume) ?? 0,
    });

    if (TIPURI_INTERZISE.has(ev.tip)) return respins(`tip-nepermis:${ev.tip}`);
    if (ev.tip !== "serviciu") return respins(`tip-necunoscut:${ev.tip}`);
    if (!permise.has(ev.nume)) return respins("nu-e-in-whitelist");
    if (inCurs.has(ev.nume)) return respins("repornire-deja-in-curs");
    if (opriti.has(ev.nume)) return oprit("deja-oprit-asteapta-lord");
    if (efectuate >= 1) {
      opriti.add(ev.nume);
      return oprit("a-doua-cadere");
    }

    inCurs.add(ev.nume);
    try {
      let repornit: boolean;
      try {
        repornit = await deps.reporneste(ev.nume);
      } catch {
        // Repornirea aruncata nu a consumat bugetul: retry permis, fara stop.
        return respins("eroare-la-repornire");
      }
      if (!repornit) {
        reporniri.set(ev.nume, efectuate + 1);
        opriti.add(ev.nume);
        return oprit("repornire-esuata");
      }
      // Numaram abia dupa ce reporneste a intors true.
      reporniri.set(ev.nume, efectuate + 1);
      const sanatos = await deps.verificaSanatate(ev.nume);
      if (!sanatos) {
        opriti.add(ev.nume);
        return oprit("health-check-esuat");
      }
      return {
        stare: "repornit-si-sanatos",
        eticheta: "Repornit o dată și sănătos",
        nume: ev.nume,
        reporniriEfectuate: 1,
      };
    } catch {
      opriti.add(ev.nume);
      return oprit("eroare-la-verificarea-sanatatii");
    } finally {
      inCurs.delete(ev.nume);
    }
  }

  /** Resetarea bugetului de repornire o face doar Lord, explicit. */
  function reseteaza(nume: string, opt: { aprobatDeLord: boolean }): boolean {
    if (!opt.aprobatDeLord) return false;
    reporniri.delete(nume);
    opriti.delete(nume);
    return true;
  }

  function stare(nume: string): { reporniri: number; oprit: boolean } {
    return { reporniri: reporniri.get(nume) ?? 0, oprit: opriti.has(nume) };
  }

  return { gestioneazaCadere, reseteaza, stare };
}
