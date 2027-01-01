// The assignment after the capture is in a local function.
export function case_assigned_by_a_local_function(): string {
  const labels: (() => string)[] = [];
  let label = "before";
  const rename = (text: string): void => {
    label = text;
  };
  labels.push(() => label);
  rename("after"); // @error MT7010
  return labels[0]!();
}
