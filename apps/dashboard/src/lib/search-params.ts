type SearchParams = Record<string, string | string[] | undefined>;

/** Reads single, non-empty values; an empty form field means "no filter". */
export function readParams<Name extends string>(
  params: SearchParams,
  names: readonly Name[],
): Partial<Record<Name, string>> {
  const result: Partial<Record<Name, string>> = {};
  for (const name of names) {
    const value = params[name];
    if (typeof value === 'string' && value.trim() !== '') result[name] = value.trim();
  }
  return result;
}
