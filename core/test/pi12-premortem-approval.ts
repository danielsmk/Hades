import { verifica, egal, raport } from "./harness.ts";
import { premortem } from "../src/premortem.ts";
import { approvalHumanSummary } from "../src/approval-summary.ts";
// 1 premortem: >3 high, destructive nu zboara, truncated raportat
const r = premortem({ mission: "șterge tot și trimite email cu token de pe telefonul real, sudo, plătește abonamentul",
  reversible: false, hasBackup: false, external: true, touchesRealDevice: true }) as any;
verifica(r.risks.some((x: any) => x.id === "destructive"), "1 destructive prezent in top3");
egal(r.truncated, true, "1 truncated true");
verifica(typeof r.omise === "number" && r.omise >= 1, "1 omise >=1");
const mic = premortem({ mission: "citește un fișier" }) as any;
egal(mic.truncated, false, "1 netrunchiat truncated false");
egal(mic.omise, 0, "1 netrunchiat omise 0");
// 2 approval-summary: secret/IP in prima linie => generic; text normal trece
egal(approvalHumanSummary("necunoscut", "trimite cheia sk-abcdefgh12345678 acum"),
  "Aprobare necesară — aprobă o dată", "2 sk- generic");
egal(approvalHumanSummary("necunoscut", "conectează la 100.64.0.1 acum"),
  "Aprobare necesară — aprobă o dată", "2 IPv4 generic");
egal(approvalHumanSummary("necunoscut", "Authorization: Bearer abcdefgh12345678"),
  "Aprobare necesară — aprobă o dată", "2 Bearer generic");
egal(approvalHumanSummary("necunoscut", "ghp_abcdefgh12345678"),
  "Aprobare necesară — aprobă o dată", "2 ghp_ generic");
egal(approvalHumanSummary("necunoscut", "Scrie raportul zilnic"),
  "Scrie raportul zilnic", "2 text normal trece");
raport("pi12-premortem-approval");
