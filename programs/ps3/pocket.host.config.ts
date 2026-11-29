import { defineHostConfig } from "../../framework/src/host-config.ts";
import { build } from "../../tools/build/programs/ps3.ts";
export default defineHostConfig({ host: "../../hosts/ps3-runtime/pocket.host.json", build });
