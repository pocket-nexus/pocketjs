// The constraint has a field of any text, and the argument stores one of two.
type Side = "left" | "right";

interface Panel {
  side: Side;
}

const rename = <T extends { side: string }>(value: T, side: string): T => {
  value.side = side; // @error MT7041
  return value;
};

export function case_rename(): boolean {
  const panel: Panel = { side: "left" };
  return rename(panel, "top").side === "left";
}
