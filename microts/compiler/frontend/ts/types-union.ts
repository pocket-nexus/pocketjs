// What is wrong with a union that has no representation.
import type ts from "typescript";
import { literalText } from "../../types/print.ts";
import { type Problem, problem, type TypeEnv, typeText } from "./types-form.ts";
import type { Tag } from "./types-literal.ts";

/** `objects`: every member is an object type, and they have no discriminant. */
export function unionProblem(type: ts.Type, objects: boolean, env: TypeEnv): Problem {
  return problem(
    "MT1032",
    type,
    objects
      ? `the object types in ${typeText(type, env)} have no common property with a literal type`
      : `the union ${typeText(type, env)} is not a set of literals, a union of object types, or one type with \`null\` or \`undefined\``,
    {
      help: objects
        ? "add a property such as `kind` with a different literal type to every member"
        : "use one type, or a union of object types with a property such as `kind: \"text\"` in each",
    },
  ).problem;
}

export function repeatedTag(type: ts.Type, name: string, tags: readonly [Tag, Tag], env: TypeEnv): Problem {
  const nodes = tags.flatMap(({ field: { declaration } }) => (declaration === null ? [] : [declaration]));
  return problem("MT1036", type, `two members of ${typeText(type, env)} have the value \`${literalText(tags[0].value)}\` for \`${name}\``, {
    labels: nodes.map((node) => ({ node, message: "this member has the value" })),
    help: "give every member its own value",
  }).problem;
}
