/** Whether a string is an IBAN with a correct ISO 13616 mod-97 check (spaces and case ignored). */
export function validIban(number: string): boolean {
  const s = number.replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  // Swiss and Liechtenstein IBANs have one length.
  if (/^(CH|LI)/.test(s) && s.length !== 21) return false;
  let rest = 0;
  for (const c of s.slice(4) + s.slice(0, 4)) {
    const v = parseInt(c, 36);
    rest = (rest * (v > 9 ? 100 : 10) + v) % 97;
  }
  return rest === 1;
}
