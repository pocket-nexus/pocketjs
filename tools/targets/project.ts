import { findHostConfig, loadHostConfig } from "../profile-resolver.ts";
import type { PocketProfile } from "../../framework/src/profile.ts";
import type { ToolchainManifest } from "./toolchain.ts";
import { HOST_IDS } from "./types.ts";

export interface ProjectToolchain {
  readonly toolchain: ToolchainManifest;
  readonly hosts: readonly string[];
  readonly profile: PocketProfile;
  readonly title?: string;
}
export interface ProjectConfiguration {
  readonly config: string | null;
  readonly profiles: readonly PocketProfile[];
  readonly build: boolean;
  readonly toolchain?: ToolchainManifest;
  readonly hosts?: readonly string[];
  /** Every toolchain declared across the config's host targets (build and genericRuntime). */
  readonly toolchains?: readonly ProjectToolchain[];
}
export type ProjectResult =
  | { readonly ok: true; readonly project: ProjectConfiguration }
  | { readonly ok: false; readonly diagnostics: readonly string[] };

export const findProjectConfig = findHostConfig;

/** Resolve the host config nearest to a directory, or the named one. */
export async function loadProject(directory: string, explicitConfig?: string): Promise<ProjectResult> {
  const path = explicitConfig ?? findHostConfig(directory);
  if (!path) return { ok: true, project: { config: null, profiles: [], build: false } };
  try {
    const loaded = await loadHostConfig(path);
    const toolchains: ProjectToolchain[] = [];
    const seen = new Set<string>();
    const pushToolchain = (
      toolchain: ToolchainManifest | undefined,
      hosts: readonly string[],
      profile: PocketProfile,
      title?: string,
    ) => {
      if (!toolchain || seen.has(toolchain.target)) return;
      seen.add(toolchain.target);
      toolchains.push({ toolchain, hosts, profile, ...(title ? { title } : {}) });
    };
    for (const target of loaded.targets ?? []) {
      if (target.build?.toolchain) {
        pushToolchain(target.build.toolchain, target.build.hosts, target.profile, target.title);
      }
      if (target.genericRuntime?.toolchain) {
        pushToolchain(target.genericRuntime.toolchain, target.build?.hosts ?? HOST_IDS, target.profile, target.title);
      }
    }
    const first = toolchains[0];
    const hasBuild = Boolean(loaded.value.build) || (loaded.targets ?? []).some(target => Boolean(target.build));
    const firstHosts = loaded.value.build?.hosts ?? first?.hosts;
    return {
      ok: true,
      project: {
        config: loaded.path,
        profiles: loaded.profiles,
        build: hasBuild,
        ...(first ? { toolchain: first.toolchain } : {}),
        ...(firstHosts ? { hosts: firstHosts } : {}),
        ...(toolchains.length ? { toolchains } : {}),
      },
    };
  } catch (error) {
    return { ok: false, diagnostics: [`${path}: ${error instanceof Error ? error.message : String(error)}`] };
  }
}
