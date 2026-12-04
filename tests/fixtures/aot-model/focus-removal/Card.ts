export function createCard(label: string) {
  function load(): void { console.log("mount " + label); }
  function release(): void { console.log("unmount " + label); }
  return { load, release };
}
