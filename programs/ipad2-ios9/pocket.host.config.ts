import { defineHostConfig } from "../../framework/src/host-config.ts";
import { build } from "../../tools/build/programs/ipad2-ios9.ts";

export default defineHostConfig({ host: "../../hosts/ipad2-ios9-dev/pocket.host.json", build });
