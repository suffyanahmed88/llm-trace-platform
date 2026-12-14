import { RE2JS } from 're2js';

/**
 * RE2 matches in time that is linear in the text, so there is no catastrophic backtracking. The
 * time also grows with the compiled size, and a short pattern such as (a{100}){10} can be large.
 */
const MAX_PROGRAM_SIZE = 1_000;

/** Throws an Error with a message for the client if the pattern cannot be used. */
export function compileSafeRegex(
  pattern: string,
  options: { ignoreCase: boolean },
): (text: string) => boolean {
  const regex = RE2JS.compile(pattern, options.ignoreCase ? RE2JS.CASE_INSENSITIVE : 0);
  if (regex.programSize() > MAX_PROGRAM_SIZE) {
    throw new Error('the pattern is too complex; use fewer or smaller repetitions');
  }
  return (text) => regex.matcher(text).find();
}
