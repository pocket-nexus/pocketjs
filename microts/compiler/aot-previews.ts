/** Preview defaults for models that exist as `.d.ts` declarations only. */
import type { ModelPreviews } from "../../framework/compiler/model-path.ts";
import { resolveVueAotMock } from "./aot-browser.ts";
import { resolveSolidAotMock, resolveSolidAotModel } from "./aot-solid-browser.ts";

export const modelPreviews: ModelPreviews = {
  resolve(importer, specifier, entry) {
    const vue = importer.endsWith(".vue");
    const code = vue ? resolveVueAotMock(importer, specifier) : resolveSolidAotMock(importer, specifier, entry);
    return code === undefined ? undefined : { path: vue ? importer : resolveSolidAotModel(importer, specifier, entry)!, code };
  },
};
