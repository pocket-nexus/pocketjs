import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { PAK_DTYPE } from "../../contracts/spec/spec.ts";
import type { BuildInputs } from "./build-inputs.ts";
import type { PakBlob } from "./pak.ts";

/** Only the build host imports Three.js. Scene modules have their own dependency graph. */
export async function bakeMoteScenes(directory: string, inputs: BuildInputs): Promise<PakBlob[]> {
  const manifest = resolve(directory, "mote.json");
  inputs.optional(manifest);
  if (!existsSync(manifest)) return [];
  const root = process.env.POCKET_MOTE_ROOT;
  if (!root) throw new Error("mote.json requires POCKET_MOTE_ROOT pointing to a pocket-mote checkout");
  const compiler = resolve(root, "compiler/scene.ts");
  const { compileAsset } = await import(pathToFileURL(compiler).href);
  if (typeof compileAsset !== "function") throw new Error("Mote compiler needs binary scene support");
  const entries = await Bun.file(manifest).json();
  if (!entries || Array.isArray(entries) || typeof entries !== "object")
    throw new Error("mote.json must map scene names to Three.js modules");
  const result: PakBlob[] = [];
  const files = [compiler];
  for (const [name, path] of Object.entries(entries)) {
    if (!/^[A-Za-z0-9_-]+$/.test(name) || typeof path !== "string" || !path)
      throw new Error("Invalid scene entry in mote.json: " + name);
    const entry = path.startsWith("mote:") ? resolve(root, path.slice(5)) : resolve(dirname(manifest), path);
    const source = await import(pathToFileURL(entry).href);
    const data = compileAsset(source.default ?? source.scene, source.camera, source.clip);
    if (!(data instanceof Uint8Array)) throw new Error("Expected a binary Mote scene");
    files.push(entry);
    result.push({ key: "mote:" + name, dtype: PAK_DTYPE.u8, data });
    console.log("  mote: " + name + " " + data.length + " bytes");
  }
  await inputs.compiler(files, root);
  return result;
}
