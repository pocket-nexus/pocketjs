// Model tasks in a guest build. A module that imports a frame wait runs its
// async functions as generators: the frame loop steps them
// (framework/src/model-tasks.ts), so a wait ends at a frame boundary
// and not in the engine's job queue. The rewrite reads syntax only.
import ts from "typescript";

const WAITS = new Set(["frames", "after", "until", "join", "all", "any", "cancel", "createNodeRef"]);
const WAIT_MODULES = /^@pocketjs\/framework\/(?:(?:solid|vue-vapor)\/std|model\/tasks|animation)$/;

function importsWait(ast: ts.SourceFile): boolean {
  return ast.statements.some(statement => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return false;
    const clause = statement.importClause, names = clause?.namedBindings;
    return !clause?.isTypeOnly && WAIT_MODULES.test(statement.moduleSpecifier.text) && !!names && ts.isNamedImports(names) &&
      names.elements.some(element => !element.isTypeOnly && WAITS.has((element.propertyName ?? element.name).text));
  });
}

/** The module with its tasks rewritten; undefined when it declares none. */
export function transformModelTasks(source: string, filename: string, framework: "solid" | "vue-vapor"): string | undefined {
  if (!/\.ts$/.test(filename) || filename.endsWith(".d.ts") || !source.includes("async")) return;
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  if (!importsWait(ast)) return;
  let runtime = "__pocketTasks";
  while (source.includes(runtime)) runtime += "_";
  const scope = `${runtime}Scope`;
  const edits: { at: number; end: number; text: string }[] = [];
  const insert = (at: number, text: string) => edits.push({ at, end: at, text });
  const scopes = new Set<ts.Node>();
  // The tasks of a factory belong to the instance it returns.
  const owner = (node: ts.Node): ts.Block | ts.SourceFile => {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (ts.isSourceFile(parent)) return parent;
      if (ts.isBlock(parent) && ts.isFunctionLike(parent.parent)) return parent;
    }
    return ast;
  };
  const visit = (node: ts.Node, task: boolean): void => {
    if (ts.isFunctionLike(node)) {
      const modifier = ts.canHaveModifiers(node) ? ts.getModifiers(node)?.find(m => m.kind === ts.SyntaxKind.AsyncKeyword) : undefined;
      if (modifier) {
        if (!ts.isFunctionDeclaration(node) || !node.body || !node.name) {
          const { line, character } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
          throw new Error(`${filename}:${line + 1}:${character + 1}: a model task is an async function declaration`);
        }
        edits.push({ at: modifier.getStart(ast), end: modifier.end, text: "" });
        if (node.type) edits.push({ at: node.type.getStart(ast), end: node.type.end, text: "any" });
        insert(node.body.getStart(ast) + 1, ` return ${scope}(${node.name.text}, function* () {`);
        insert(node.body.end - 1, "}); ");
        scopes.add(owner(node));
      }
      ts.forEachChild(node, child => visit(child, !!modifier));
      return;
    }
    if (task && ts.isAwaitExpression(node)) {
      // No parenthesis opens a statement: after a line without a semicolon it would be a call.
      const statement = ts.isExpressionStatement(node.parent);
      edits.push({ at: node.getStart(ast), end: node.expression.getStart(ast), text: statement ? "yield " : "(yield " });
      ts.forEachChild(node, child => visit(child, task));
      if (!statement) insert(node.end, ")");
      return;
    }
    ts.forEachChild(node, child => visit(child, task));
  };
  visit(ast, false);
  if (!scopes.size) return;
  for (const block of scopes) if (!ts.isSourceFile(block)) insert(block.getStart(ast) + 1, ` const ${scope} = ${runtime}();`);
  // Stable order: edits at one position apply in the order they were added.
  const ordered = edits.map((edit, index) => ({ ...edit, index })).sort((a, b) => a.at - b.at || a.index - b.index);
  let out = "", at = 0;
  for (const edit of ordered) { out += source.slice(at, edit.at) + edit.text; at = edit.end; }
  out += source.slice(at);
  const root = [...scopes].some(ts.isSourceFile) ? ` const ${scope} = ${runtime}();` : "";
  // One line, so that the positions of diagnostics keep their line numbers.
  return `import { createModelTasks as ${runtime} } from "@pocketjs/framework/${framework}/reactive";${root} ${out}`;
}
