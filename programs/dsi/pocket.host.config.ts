import { defineHostConfig } from "../../framework/src/host-config.ts";
import { build } from "../../tools/build/programs/dsi.ts";
export default defineHostConfig({ host: "../../hosts/nintendo-dsi/pocket.host.json", build });
