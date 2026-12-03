import { parse } from "@vue/compiler-sfc";
import { parse as parseTemplate, NodeTypes, type ElementNode } from "@vue/compiler-dom";
import ts from "typescript";

/** Joins a static class with the branches of a conditional :class, so that the
 *  collector sees complete class literals. */
export function mergeVueClasses(source: string, filename: string): string {
  const descriptor = parse(source, { filename }).descriptor;
  if (!descriptor.template || !descriptor.scriptSetup) return source;
  const script = ts.createSourceFile(filename + ".ts", descriptor.scriptSetup.content, ts.ScriptTarget.Latest, true);
  const hosts = new Set<string>();
  for (const statement of script.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== "@pocketjs/framework/vue-vapor/components") continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) for (const binding of bindings.elements) {
      if (["View", "Text", "Image"].includes(binding.propertyName?.text ?? binding.name.text)) hosts.add(binding.name.text);
    }
  }
  const root = parseTemplate(descriptor.template.content);
  const edits: { start: number; end: number; text: string }[] = [];
  const offset = descriptor.template.loc.start.offset;
  const printer = ts.createPrinter({ removeComments: true });
  const escapeAttribute = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  function visit(node: ElementNode) {
    if (hosts.has(node.tag)) {
      const fixed = node.props.find(p => p.type === NodeTypes.ATTRIBUTE && p.name === "class");
      const dynamic = node.props.find(p => p.type === NodeTypes.DIRECTIVE && p.name === "bind" &&
        p.arg?.type === NodeTypes.SIMPLE_EXPRESSION && p.arg.content === "class");
      if (fixed?.type === NodeTypes.ATTRIBUTE && fixed.value && dynamic?.type === NodeTypes.DIRECTIVE && dynamic.exp?.type === NodeTypes.SIMPLE_EXPRESSION) {
        const prefix = fixed.value.content;
        const file = ts.createSourceFile("class.ts", `(${dynamic.exp.content})`, ts.ScriptTarget.Latest, true);
        const statement = file.statements[0];
        function merge(expression: ts.Expression): ts.Expression | undefined {
          if (ts.isParenthesizedExpression(expression)) return merge(expression.expression);
          if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
            return ts.factory.createStringLiteral(`${prefix} ${expression.text}`.trim());
          }
          if (ts.isConditionalExpression(expression)) {
            const yes = merge(expression.whenTrue), no = merge(expression.whenFalse);
            if (yes && no) return ts.factory.updateConditionalExpression(expression, expression.condition, expression.questionToken, yes, expression.colonToken, no);
          }
        }
        if (statement && ts.isExpressionStatement(statement) && ts.isParenthesizedExpression(statement.expression) && ts.isConditionalExpression(statement.expression.expression)) {
          const merged = merge(statement.expression.expression);
          if (merged) {
            edits.push({ start: offset + fixed.loc.start.offset, end: offset + fixed.loc.end.offset, text: "" });
            edits.push({ start: offset + dynamic.loc.start.offset, end: offset + dynamic.loc.end.offset,
              text: `:class="${escapeAttribute(printer.printNode(ts.EmitHint.Expression, merged, file))}"` });
          }
        }
      }
    }
    for (const child of node.children) if (child.type === NodeTypes.ELEMENT) visit(child);
  }
  for (const child of root.children) if (child.type === NodeTypes.ELEMENT) visit(child);
  for (const edit of edits.sort((a, b) => b.start - a.start)) source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
  return source;
}
