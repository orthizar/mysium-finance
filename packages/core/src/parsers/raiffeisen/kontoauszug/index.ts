import { bankStatement, ROWS } from "../../bank-statement";

export const parser = bankStatement({
  kind: "raiffeisen",
  institution: "Raiffeisen",
  mark: /Ra[iï]ffeisenbank|(www\.|@)raiffeisen\.ch/i,
  layout: ROWS.turnover,
});
