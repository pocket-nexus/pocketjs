// The guest's view of a pattern: construction and matching by the engine that runs the tests.

/** Whether the guest constructs the pattern. */
export function guestAccepts(text: string, flags: string): boolean {
  try {
    new RegExp(text, flags);
    return true;
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

/** Every character from 0 to `top` for which the guest's pattern matches the character alone. */
export function guestMembers(pattern: RegExp, top: number): number[] {
  const members: number[] = [];
  for (let char = 0; char <= top; char++) {
    if (!pattern.test(String.fromCodePoint(char))) continue;
    if (members[members.length - 1] === char - 1) members[members.length - 1] = char;
    else members.push(char, char);
  }
  return members;
}
