/**
 * The preset, the card-category mapping and the seed merchant rules.
 * Keys are stable: rules, budgets and model labels refer to them.
 */
export interface Category {
  id: string;
  name: string;
  kind: "expense" | "income" | "transfer" | "savings";
  parent?: string;
}

const tree: [string, string, Category["kind"], [string, string][]][] = [
  ["housing", "Housing", "expense", [["rent", "Rent"], ["energy", "Energy & water"], ["furnishing", "Furniture & household"], ["garden", "Garden & DIY"]]],
  ["food", "Food", "expense", [["groceries", "Groceries"], ["restaurants", "Restaurants & bars"], ["takeaway", "Takeaway & snacks"], ["bakery", "Bakery"]]],
  ["transport", "Transport", "expense", [["public", "Public transport"], ["fuel", "Fuel & charging"], ["parking", "Parking & tolls"], ["car", "Car & road tax"], ["taxi", "Taxi"], ["bike", "Bike"]]],
  ["health", "Health", "expense", [["insurance", "Health insurance"], ["medical", "Doctor & hospital"], ["pharmacy", "Pharmacy & optician"], ["dental", "Dental"]]],
  ["communication", "Communication", "expense", [["mobile", "Mobile & internet"], ["digital", "Software & cloud"]]],
  ["leisure", "Leisure", "expense", [["subscriptions", "Streaming & media"], ["games", "Games"], ["culture", "Events & culture"], ["sport", "Sport & wellness"], ["travel", "Travel & hotels"], ["hobbies", "Hobbies"]]],
  ["shopping", "Shopping", "expense", [["clothing", "Clothing & shoes"], ["electronics", "Electronics"], ["general", "Department stores & online"], ["second-hand", "Second hand"]]],
  ["personal", "Personal", "expense", [["care", "Hair & beauty"], ["gifts", "Gifts & flowers"], ["tobacco", "Tobacco"]]],
  ["education", "Education", "expense", [["tuition", "School & courses"], ["books", "Books"]]],
  ["finance", "Fees & taxes", "expense", [["fees", "Bank & card fees"], ["taxes", "Taxes"], ["fines", "Fines"], ["insurance", "Other insurance"]]],
  ["other", "Other", "expense", [["uncategorised", "Uncategorised"], ["cash", "Cash withdrawals"], ["payments", "Payments to people"]]],
  ["income", "Income", "income", [["salary", "Salary"], ["refunds", "Refunds & insurance benefits"], ["interest", "Interest & distributions"], ["received", "Money from people"], ["other", "Other income"]]],
  ["transfer", "Transfers", "transfer", [["own", "Between own accounts"], ["card", "Card top-ups & payments"]]],
  ["savings", "Saving & investing", "savings", [["funds", "Funds"], ["pillar3a", "Pillar 3a"], ["external", "Other banks & brokers"]]],
];

export const CATEGORIES: Category[] = tree.flatMap(([id, name, kind, kids]) => [
  { id, name, kind },
  ...kids.map(([k, n]) => ({ id: `${id}.${k}`, name: n, kind, parent: id })),
]);

export const UNCATEGORISED = "other.uncategorised";

/** Visa/Mastercard merchant-category text (German, as printed on the bill) → category. */
export const HINTS: [RegExp, string][] = [
  [/Lebensmittel|Supermarkt/i, "food.groceries"],
  [/Restaurants|Fast.?Food|Party-Service/i, "food.restaurants"],
  [/Bäckerei/i, "food.bakery"],
  [/Tankstelle|Aufladung E-Fahrzeug/i, "transport.fuel"],
  [/Parking|Strassen- und Brückengebühren/i, "transport.parking"],
  [/Transportunternehmen|Transportdienstleistung|Fluggesellschaft|^Swiss$/i, "transport.public"],
  [/Taxi/i, "transport.taxi"],
  [/Fahrrad/i, "transport.bike"],
  [/Digitale Spiele|Digitale Güter.*Spiele|Spielsalons/i, "leisure.games"],
  [/TV und Streaming|Digitale Medien|Schallplatten/i, "leisure.subscriptions"],
  [/Digitale Güter|Datenverarbeitung|Computer Netzwerke|Software/i, "communication.digital"],
  [/Telegramme|Telekommunikation/i, "communication.mobile"],
  [/Theater|Kino|Freizeiteinrichtungen/i, "leisure.culture"],
  [/Heilbäder|Sportgeschäft|Fitness/i, "leisure.sport"],
  [/Hotel|Reisebüro/i, "leisure.travel"],
  [/Bekleidung|Schuh/i, "shopping.clothing"],
  [/Computergeschäft|Elektronik/i, "shopping.electronics"],
  [/Warenhaus|Kleinhandel/i, "shopping.general"],
  [/Gebrauchtwaren/i, "shopping.second-hand"],
  [/Möbel|Einrichtung/i, "housing.furnishing"],
  [/Garten|Do it yourself|Bau Center/i, "housing.garden"],
  [/Strom, Gas, Wasser/i, "housing.energy"],
  [/Frisör|Beauty|Kosmetik/i, "personal.care"],
  [/Blumen/i, "personal.gifts"],
  [/Zigarren|Tabak/i, "personal.tobacco"],
  [/Optiker|Drogerie|Apotheke/i, "health.pharmacy"],
  [/Arzt|Spital|Zahnarzt/i, "health.medical"],
  [/Buchhandlung/i, "education.books"],
  [/Schule/i, "education.tuition"],
  [/Bankdienstleistungen/i, "finance.fees"],
  [/Bussen/i, "finance.fines"],
  [/Oeffentliche Dienstleistung/i, "finance.taxes"],
  // A Yuh transfer that names nobody: money exchanged between the account's own currencies.
  [/^Yuh Währungstausch$/, "transfer.own"],
];

/** Seed merchant rules (case-insensitive substring of the merchant/counterparty). */
export const SEEDS: [RegExp, string][] = [
  // Yuh securities and interest lines. First: an instrument's name must not reach a merchant rule.
  [/^(Kauf|Verkauf) - [\d'’.,]+ /, "savings.funds"],
  [/^(Dividende - |Habenzinsen$)/, "income.interest"],
  // Money out is never income: a dividend taken back stays with the securities, away from the merchant rules.
  [/^Dividende - /, "savings.funds"],
  [/^(COOP|MIGROS|MIGROLINO|LIDL|ALDI|DENNER|VOLG|SPAR|LANDI)\b|^MG /i, "food.groceries"],
  [/COOP PRONTO|AVEC|MIGROLINO/i, "food.groceries"],
  [/MCDONALD|BURGER KING|JUSTEAT|JUST EAT|UBER ?EATS|SMOOD|KEBAB|SNACK|IMBISS|SUBWAY/i, "food.takeaway"],
  [/\bSBB\b|EASYRIDE|POSTAUTO|BLS\b|BERNMOBIL|FAIRTIQ/i, "transport.public"],
  [/PARKING|PARKINGPAY/i, "transport.parking"],
  [/\bBP\b|SHELL|AVIA|ECOTANK|TANKSTELLE|SOCAR|ENI\b/i, "transport.fuel"],
  [/STRASSENVERKEHRS|MOTORFAHRZEUG/i, "transport.car"],
  [/VISANA|SWICA|HELSANA|CSS\b|SANITAS|ASSURA/i, "health.insurance"],
  [/APOTHEKE|PHARM|FIELMANN|OPTIK/i, "health.pharmacy"],
  [/SPITAL|ARZT|PRAXIS/i, "health.medical"],
  [/ZAHN|DENTAL/i, "health.dental"],
  [/WINGO|SWISSCOM|SALT\b|SUNRISE|YALLO|INIT7/i, "communication.mobile"],
  [/INFOMANIAK|HETZNER|GITHUB|OPENAI|ANTHROPIC|APPLE\.COM|GOOGLE/i, "communication.digital"],
  [/NETFLIX|SPOTIFY|DISNEY|YOUTUBE/i, "leisure.subscriptions"],
  [/IKEA|JUMBO|HORNBACH|BAUHAUS|OBI\b/i, "housing.furnishing"],
  [/GALAXUS|DIGITEC|BRACK|AMAZON|ZALANDO/i, "shopping.general"],
  [/STEUERVERWALTUNG|STEUERAMT|GEMEINDE.*STEUER/i, "finance.taxes"],
  [/FACHHOCHSCHULE|SCHULE|UNIVERSIT|GIBB/i, "education.tuition"],
  [/HAIR|COIFFEUR|KOSMETIK|BARBER/i, "personal.care"],
  [/ZUSCHLAG CHF IM AUSLAND|DEPOTGEBÜHR|KONTOFÜHRUNG|JAHRESGEBÜHR/i, "finance.fees"],
  [/ZINSABSCHLUSS|AUSSCHÜTTUNG/i, "income.interest"],
  [/ZEICHNUNG VON FONDSANTEILEN|FONDSSPARPLAN/i, "savings.funds"],
  [/VORSORGE|ALLIANZ.*LEBEN|SÄULE 3A|3A/i, "savings.pillar3a"],
  // Only Revolut is known to be investing (crypto). Other banks could be anything, so they go to review.
  [/REVOLUT/i, "savings.external"],
  [/BARGELD|BANCOMAT|POSTOMAT|GELDAUTOMAT/i, "other.cash"],
];
