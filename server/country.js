import flags from 'flag-icons/country.json' with { type: 'json' };

export const flagCodes = new Set(flags.filter(flag => flag.iso === true).map(flag => flag.code));

export function countryCode(value) {
  if (typeof value !== 'string' || !/^[A-Za-z]{2}$/.test(value)) return null;
  return flagCodes.has(value.toLowerCase()) ? value.toUpperCase() : null;
}
