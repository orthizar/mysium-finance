import { bankStatement } from "../../bank-statement";

export const parser = bankStatement({
  kind: "valiant",
  institution: "Valiant",
  mark: /ValiantBankAG|valiant\.ch/i,
  layout: /Kontoabsch[lt]ussper/,
});
