// Model tasks in a guest build. In a `.ts` module that imports a frame wait,
// an async function declaration runs as a generator the frame loop resumes
// (framework/src/guest-tasks.ts): its waits end at a frame boundary, inside the
// frame's batch, and a second call restarts it. Every other async function
// stays as written and awaits the same values. The rewrite reads syntax only.
import ts from "typescript";

const WAITS = new Set(["frames", "after", "until", "join", "all", "any", "cancel", "createNodeRef"]);
const WAIT_MODULES = /^@pocketjs\/framework\/(?:(?:solid|vue-vapor)\/(?:std|animation)|model\/tasks|animation)$/;

function importsWait(ast: ts.SourceFile): boolean {
  return ast.statements.some(statement => {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) return false;
    const clause = statement.importClause, names = clause?.namedBindings;
    return !clause?.isTypeOnly && WAIT_MODULES.test(statement.moduleSpecifier.text) && !!names && ts.isNamedImports(names) &&
      names.elements.some(element => !element.isTypeOnly && WAITS.has((element.propertyName ?? element.name).text));
  });
}

/** The body's own awaits; undefined when a generator cannot stand in for it. */
function awaits(body: ts.Block): ts.AwaitExpression[] | undefined {
  const found: ts.AwaitExpression[] = [];
  let native = false;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isAwaitExpression(node)) found.push(node);
    if (ts.isForOfStatement(node) && node.awaitModifier || ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing) native = true;
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return native ? undefined : found;
}

/** The module with its tasks rewritten; undefined when it declares none. */
export function transformModelTasks(source: string, filename: string, framework: "solid" | "vue-vapor"): string | undefined {
  if (!filename.endsWith(".ts") || filename.endsWith(".d.ts") || !source.includes("async")) return;
  const ast = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  if (!importsWait(ast)) return;
  let runtime = "__pocketTasks";
  while (source.includes(runtime)) runtime += "_";
  // The task functions of each block, in the order of their ids.
  const scopes = new Map<ts.Block | ts.SourceFile, { name: string; functions: string[] }>();
  const edits: { at: number; end: number; text: string }[] = [];
  const insert = (at: number, text: string) => edits.push({ at, end: at, text });
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isFunctionDeclaration(node) || !node.name || !node.body || node.asteriskToken) return;
    const modifier = node.modifiers?.find(m => m.kind === ts.SyntaxKind.AsyncKeyword), block = node.parent;
    if (!modifier || !ts.isSourceFile(block) && !ts.isBlock(block)) return;
    const own = awaits(node.body);
    if (!own) return;
    let scope = scopes.get(block);
    if (!scope) scopes.set(block, scope = { name: `${runtime}${scopes.size}`, functions: [] });
    edits.push({ at: modifier.getStart(ast), end: modifier.end, text: "" });
    insert(node.body.getStart(ast) + 1, ` return ${scope.name}(${scope.functions.length}, this, arguments, function* () {`);
    scope.functions.push(node.name.text);
    for (const expression of own) {
      // No parenthesis opens a statement: after a line without a semicolon it would be a call.
      const statement = ts.isExpressionStatement(expression.parent);
      edits.push({ at: expression.getStart(ast), end: expression.expression.getStart(ast), text: statement ? "yield " : "(yield " });
      if (!statement) insert(expression.end, ")");
    }
    insert(node.body.end - 1, "\n}); ");
  };
  visit(ast);
  if (!scopes.size) return;
  // Declared functions are initialized when their block is entered.
  const declaration = (scope: { name: string; functions: string[] }) => ` const ${scope.name} = ${runtime}([${scope.functions.join(", ")}]);`;
  let head = `import { createModelTasks as ${runtime} } from "@pocketjs/framework/${framework}/reactive";`;
  for (const [block, scope] of scopes) if (ts.isSourceFile(block)) head += declaration(scope); else insert(block.getStart(ast) + 1, declaration(scope));
  // At one position insertions precede the replaced token and keep the order they were added:
  // the scope of a block inside a task follows the task's wrapper.
  const ordered = edits.map((edit, index) => ({ ...edit, index }))
    .sort((a, b) => a.at - b.at || Number(a.end > a.at) - Number(b.end > b.at) || a.index - b.index);
  let out = "", at = 0;
  for (const edit of ordered) { out += source.slice(at, edit.at) + edit.text; at = edit.end; }
  // One line, so that diagnostics keep their line numbers.
  return `${head} ${out}${source.slice(at)}`;
}
