/** Model inference precedes view contracts and shares their checker and type names. */
import ts from "typescript";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { modelConfiguration } from "./aot-model-config.ts";
import { analyzeModel } from "./aot-model-frontend.ts";
import type { ModelModule, ModelProgram } from "./aot-model-ir.ts";
import { fail, location, type TypeEnvironment, type TypeMapper } from "./aot-types.ts";
import type { AotProgram } from "./aot-ir.ts";

function declaresRuntimeModel(model: ModelProgram, root: string): boolean {
  if (model.modules.length > 1) return true;
  const module = model.modules.find(item => item.file === root);
  return !!module && (
    module.signals.length > 0 ||
    module.fields.length > 0 ||
    module.memos.length > 0 ||
    module.effects.length > 0 ||
    module.functions.length > 0 ||
    (module.constants?.length ?? 0) > 0 ||
    module.refs.length > 0 ||
    module.tasks.length > 0
  );
}

/** Whether a runtime import from a view reaches `target` after type-only and unused bindings are erased. */
function reachesModelByValue(target: string, views: readonly { file: string }[], environment: TypeEnvironment): boolean {
  const { program, checker } = environment;
  const targetFile = program.getSourceFile(target);
  if (!targetFile) return false;
  const compilerOptions = program.getCompilerOptions();
  const resolveModule = (specifier: string, containingFile: string): ts.SourceFile | undefined => {
    if (specifier === "solid-js" || specifier === "vue" || specifier.startsWith("@pocketjs/")) return undefined;
    if (specifier.startsWith(".")) {
      const base = resolve(dirname(containingFile), specifier);
      for (const candidate of [base, `${base}.ts`, `${base}/index.ts`, `${base}.tsx`]) {
        const found = program.getSourceFile(candidate);
        if (found) return found;
      }
    }
    const resolved = ts.resolveModuleName(specifier, containingFile, compilerOptions, ts.sys).resolvedModule?.resolvedFileName;
    return resolved ? program.getSourceFile(resolve(resolved)) : undefined;
  };
  const isValueTarget = (ident: ts.ModuleExportName): boolean => {
    const sym = checker.getSymbolAtLocation(ident);
    if (!sym) return false;
    const aliased = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
    return (aliased.flags & ts.SymbolFlags.Value) !== 0;
  };
  const referencedAsValue = (sourceFile: ts.SourceFile, localIdent: ts.Identifier): boolean => {
    if (sourceFile.fileName.endsWith(".vue")) return true;
    const localSym = checker.getSymbolAtLocation(localIdent);
    if (!localSym) return false;
    let used = false;
    const visit = (node: ts.Node): void => {
      if (used) return;
      if (ts.isImportDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeNode(node)) return;
      if (ts.isExportSpecifier(node)) {
        if (!node.isTypeOnly && checker.getExportSpecifierLocalTargetSymbol(node) === localSym) used = true;
        return;
      }
      if (ts.isIdentifier(node)) {
        const sym = ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
          ? checker.getShorthandAssignmentValueSymbol(node.parent)
          : checker.getSymbolAtLocation(node);
        if (sym === localSym) { used = true; return; }
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(sourceFile, visit);
    return used;
  };
  const visited = new Set<ts.SourceFile>();
  const queue = views.flatMap(view => {
    const file = program.getSourceFile(view.file);
    return file ? [file] : [];
  });
  while (queue.length > 0) {
    const sourceFile = queue.pop()!;
    if (visited.has(sourceFile)) continue;
    visited.add(sourceFile);
    const file = sourceFile.fileName;
    for (const stmt of sourceFile.statements) {
      if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const clause = stmt.importClause;
        if (clause?.isTypeOnly) continue;
        let keepsEdge = !clause;
        if (clause?.name && isValueTarget(clause.name) && referencedAsValue(sourceFile, clause.name)) keepsEdge = true;
        if (!keepsEdge && clause?.namedBindings) {
          if (ts.isNamespaceImport(clause.namedBindings)) {
            keepsEdge = referencedAsValue(sourceFile, clause.namedBindings.name);
          } else {
            keepsEdge = clause.namedBindings.elements.some(el => !el.isTypeOnly && isValueTarget(el.name) && referencedAsValue(sourceFile, el.name));
          }
        }
        if (!keepsEdge) continue;
        const next = resolveModule(stmt.moduleSpecifier.text, file);
        if (next === targetFile) return true;
        if (next) queue.push(next);
      } else if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const keepsEdge = !stmt.exportClause || ts.isNamespaceExport(stmt.exportClause) ||
          stmt.exportClause.elements.some(el => !el.isTypeOnly && isValueTarget(el.name));
        if (!keepsEdge) continue;
        const next = resolveModule(stmt.moduleSpecifier.text, file);
        if (next === targetFile) return true;
        if (next) queue.push(next);
      }
    }
  }
  return false;
}

export function analyzeViewModel(entry: string, views: { file: string; name: string; factory: boolean }[], sources: ReadonlyMap<string,string>, environment: TypeEnvironment, mapper: TypeMapper): ModelProgram | undefined {
  const config=modelConfiguration(entry);if(config.mode!=="compiled")return;
  // The views' program holds the root model only when a view imports it.
  const root=modelFile(entry);
  if((sources.has(root)||existsSync(root))&&!environment.program.getSourceFile(root))
    fail(location(entry,sources.get(entry)??""),`${basename(entry)} does not import its model ${basename(root)}`);
  const model=analyzeModel(root,{sources,environment,mapper,strict:mapper.strict,name:views.find(view=>view.file===entry)!.name,componentNames:views.map(view=>view.name),recursionLimit:config.recursionLimit,
    factories:views.filter(view=>view.file!==entry&&view.factory).map(view=>modelFile(view.file)),framework:entry.endsWith(".vue")?"vue":"solid"});
  if (declaresRuntimeModel(model, root) && !reachesModelByValue(root, views, environment))
    fail(location(root, sources.get(root) ?? (existsSync(root) ? readFileSync(root, "utf8") : "")), `no value import reaches model ${basename(root)}`);
  for(const view of views){const module=viewModelModule(model,view.file);if(module&&module.kind!=="pure")module.name=view.name;}
  return model;
}

/** A view's basename module, spelled like the view: the TypeScript program
 *  resolves the view's `./name` import relative to the view's own path, so a
 *  project reached through a symbolic link keeps the link's spelling. */
export function modelFile(view:string):string { return resolve(view.replace(/\.(tsx|vue)$/,".ts")); }

export function viewModelModule(model:ModelProgram|undefined,file:string):ModelModule|undefined {
  const path=modelFile(file);
  return model?.modules.find(module=>module.file===path);
}

/** Render-time calls use immutable model receivers and cannot emit commands. */
export function validateViewModelBindings(program:AotProgram):void {
  if(!program.model)return;
  for(const component of program.components){
    const module=viewModelModule(program.model,component.file);if(!module)continue;
    for(const binding of component.functions.filter(fn=>fn.binding)){
      const fn=module.functions.find(fn=>fn.name===binding.sourceName);if(!fn)continue;
      if(fn.async||fn.ledger.writes.length||fn.ledger.external)fail(fn.loc??location(module.file,""),`view binding function ${fn.name} must be synchronous and pure; writes and external commands belong to handlers or lifecycle methods`);
    }
  }
}
