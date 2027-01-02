// An array whose elements are arrays of the same type.
type Nest = Nest[];

const isEmpty = (nest?: Nest): boolean => nest === undefined || nest.length === 0; // @error MT1035

export function case_empty(): boolean {
  return isEmpty();
}
