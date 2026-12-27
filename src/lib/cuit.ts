const WEIGHTS = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];

/** CUIT con o sin guiones → `XX-XXXXXXXX-X`; null si no son 11 dígitos o no cierra el verificador. */
export function normalizeCuit(value: string): string | null {
  const match = /^(\d{2})-?(\d{8})-?(\d)$/.exec(value.trim());
  if (!match) return null;
  const [, type, number, check] = match;
  const sum = [...type, ...number].reduce((acc, digit, i) => acc + Number(digit) * WEIGHTS[i], 0);
  // Un resto que daría 10 no existe como verificador: ARCA asigna otro prefijo.
  const expected = (11 - (sum % 11)) % 11;
  return expected === Number(check) ? `${type}-${number}-${check}` : null;
}
