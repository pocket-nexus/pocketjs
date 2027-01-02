// A class extends a class of the library.
class Problem extends Error { // @error MT1037
  code = 3;
}

export function case_message(): string {
  return new Problem("full").message;
}
