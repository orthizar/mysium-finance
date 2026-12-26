import { bankStatement } from "../../bank-statement";

export const parser = bankStatement({
  kind: "clientis",
  institution: "Clientis",
  mark: /c(li|ü|ti|lt)entis\.ch/i,
  layout: /Kontoabsch[lt]ussper/,
});
