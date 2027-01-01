// The session tables the frontend fills and later stages read.
import { tableKey } from "../../driver/session.ts";
import { TypeInterner } from "../../types/interner.ts";

/** Every `TyId` of a compilation is an id of this table. */
export const TYPES = tableKey<TypeInterner>("types", () => new TypeInterner());
