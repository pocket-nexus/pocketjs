import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { POCKET_BINDING_GENERATION } from "../../contracts/spec/binding-generation.ts";

/** A file published beside the archives. */
export interface ReleaseFile {
  readonly file: string;
  readonly sha256: string;
  readonly bytes: number;
}
export interface ReleaseAsset extends ReleaseFile {
  readonly format: "tar.gz";
  readonly profileHash?: string;
  /** A runtime's stamped pocket.host.json, published as its own file so
   *  an application compiles against it without the runtime archive. */
  readonly profile?: ReleaseFile;
}
export interface ReleaseManifest {
  readonly schema: "pocket-release/1";
  readonly version: string;
  readonly revision: string;
  readonly hostAbi: number;
  readonly sdks: Readonly<Record<string, ReleaseAsset>>;
  readonly runtimes: Readonly<Record<string, ReleaseAsset>>;
  readonly source?: ReleaseAsset;
}
/** An external board/runtime repository's release manifest, checked by binding
 *  generation, profileHash and file hashes without requiring pocketjs's version. */
export interface RuntimeReleaseManifest {
  readonly schema: "pocket-runtime-release/1";
  readonly version: string;
  readonly repository?: string;
  readonly revision: string;
  readonly hostAbi: number;
  readonly pocketjs?: string;
  readonly runtimes: Readonly<Record<string, ReleaseAsset>>;
}
export type AnyRuntimeReleaseManifest = ReleaseManifest | RuntimeReleaseManifest;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const SEMVER = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/;
export function releaseVersion(version = JSON.parse(readFileSync(resolve(import.meta.dir, "../../package.json"), "utf8")).version): string {
  if (!SEMVER.test(version)) throw new Error("release requires an exact semantic version");
  return version;
}
export function releaseManifestUrl(version: string): string {
  return "https://github.com/pocket-nexus/pocketjs/releases/download/v" + releaseVersion(version) + "/pocket-release.json";
}
function validateRuntimeTable(runtimes: unknown): void {
  if (!runtimes || typeof runtimes !== "object" || Array.isArray(runtimes)) throw new Error("release has no runtimes table");
  for (const [id, asset] of Object.entries(runtimes as Record<string, ReleaseAsset>)) {
    if (!NAME.test(id)) throw new Error("invalid release target: " + id);
    validateAsset(asset);
    if (!/^sha256:[0-9a-f]{64}$/.test(asset.profileHash ?? ""))
      throw new Error("release runtime lacks profileHash: " + id);
    validateFile(asset.profile);
  }
}
export function validateReleaseManifest(value: unknown, version: string): ReleaseManifest {
  const manifest = value as ReleaseManifest;
  if (!manifest || manifest.schema !== "pocket-release/1" || manifest.version !== releaseVersion(version) ||
      !/^[0-9a-f]{40}$/.test(manifest.revision) || manifest.hostAbi !== POCKET_BINDING_GENERATION)
    throw new Error("release identity or binding generation does not match this framework");
  if (!manifest.sdks || typeof manifest.sdks !== "object" || Array.isArray(manifest.sdks)) throw new Error("release has no sdks table");
  for (const [id, asset] of Object.entries(manifest.sdks)) {
    if (!NAME.test(id)) throw new Error("invalid release target: " + id);
    validateAsset(asset);
  }
  validateRuntimeTable(manifest.runtimes);
  if (manifest.source) validateAsset(manifest.source);
  return manifest;
}
export function validateRuntimeReleaseManifest(value: unknown, expectedVersion?: string): RuntimeReleaseManifest {
  const manifest = value as RuntimeReleaseManifest;
  if (!manifest || manifest.schema !== "pocket-runtime-release/1" ||
      typeof manifest.version !== "string" || !SEMVER.test(manifest.version) ||
      (expectedVersion !== undefined && manifest.version !== releaseVersion(expectedVersion)) ||
      !/^[0-9a-f]{40}$/.test(manifest.revision) || manifest.hostAbi !== POCKET_BINDING_GENERATION)
    throw new Error("runtime release identity or binding generation does not match this framework");
  if (manifest.repository !== undefined && (typeof manifest.repository !== "string" || !manifest.repository.trim()))
    throw new Error("invalid runtime release repository");
  if (manifest.pocketjs !== undefined && (typeof manifest.pocketjs !== "string" || !manifest.pocketjs.trim() || /dirty/i.test(manifest.pocketjs)))
    throw new Error("invalid runtime release pocketjs provenance");
  validateRuntimeTable(manifest.runtimes);
  return manifest;
}
function validateAsset(asset: ReleaseAsset): void {
  if (!asset || asset.format !== "tar.gz") throw new Error("invalid release asset");
  validateFile(asset);
}
function validateFile(file: ReleaseFile | undefined): void {
  if (!file || !NAME.test(file.file) || !/^[0-9a-f]{64}$/.test(file.sha256) || !Number.isSafeInteger(file.bytes) || file.bytes <= 0)
    throw new Error("invalid release asset");
}
async function fetchManifestJson(url: string): Promise<unknown> {
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("release manifest requires HTTP(S)");
  const response = await fetch(url);
  if (!response.ok) throw new Error("release manifest unavailable: " + url + " (HTTP " + response.status + ")");
  return response.json();
}
export async function readRelease(version: string, url = releaseManifestUrl(version)): Promise<{ manifest: ReleaseManifest; url: string }> {
  return { manifest: validateReleaseManifest(await fetchManifestJson(url), version), url };
}
export async function readRuntimeRelease(options: { version?: string; manifestUrl?: string } = {}): Promise<{ manifest: AnyRuntimeReleaseManifest; url: string }> {
  const url = options.manifestUrl ?? releaseManifestUrl(releaseVersion(options.version));
  const raw = await fetchManifestJson(url) as { schema?: unknown } | null;
  if (raw && raw.schema === "pocket-runtime-release/1") {
    return { manifest: validateRuntimeReleaseManifest(raw, options.version), url };
  }
  return { manifest: validateReleaseManifest(raw, releaseVersion(options.version)), url };
}
