// Framework-aware pass-1 Babel transform + AST collection.

import { transformAsync, types as t, type PluginObj } from "@babel/core";
import type { ParserOptions } from "@babel/parser";
import solidPreset from "babel-preset-solid";
import tsPreset from "@babel/preset-typescript"; // untyped - see framework/compiler/ambient.d.ts
import { transformVueJsxVapor } from "vue-jsx-vapor/api";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileVueSfc } from "./vue-sfc-compile.ts";
import { compilerPackageDirectory, findPackageDirectory, packageVersion } from "./runtime-packages.ts";
import { pocketNexusCacheRoot } from "../../tools/targets/cache.ts";
import { resolveModelPath, type ModelPreviews } from "./model-path.ts";
import { transformModelTasks } from "./task-transform.ts";
import { exposeVaporFrameFlush } from "./vue-vapor-frame-flush.ts";
import {
  propsHelperCode,
  propsHelperId,
  ssrHelperCode,
  ssrHelperId,
  vaporHelperCode,
  vaporHelperId,
  vdomHelperCode,
  vdomHelperId,
} from "@vue-jsx-vapor/runtime/raw";
import type { BunPlugin } from "bun";
import solidPresetPkg from "babel-preset-solid/package.json";
import compilerSfcPkg from "@vue/compiler-sfc/package.json";
import vuePkg from "vue/package.json";
import vueJsxVaporPkg from "vue-jsx-vapor/package.json";
import babelCorePkg from "@babel/core/package.json";
import tsPresetPkg from "@babel/preset-typescript/package.json";
import type { PocketFramework } from "../../contracts/spec/app-config.ts";
import { FRAMEWORK_CHOICES, parseFramework } from "./framework-choice.ts";
export { parseFramework } from "./framework-choice.ts";
import { POCKET_FRAMEWORKS, SUBPATHS, resolvesIn } from "./subpaths.ts";

export type { PocketFramework };

export const RENDERER_PATH = fileURLToPath(new URL("../src/renderer.ts", import.meta.url));
export const RENDERER_SOLID_PATH = fileURLToPath(new URL("../src/renderer-solid.ts", import.meta.url));
export const RENDERER_VUE_VAPOR_PATH = fileURLToPath(new URL("../src/renderer-vue-vapor.ts", import.meta.url));

/**
 * subpath -> absolute module file, per framework — derived once from the
 * SUBPATHS registry (framework/compiler/subpaths.ts, THE declaration).
 * A missing entry means "this framework does not resolve the subpath":
 * pass 1 skips it and pass 2 falls through to Bun's package.json
 * resolution.
 */
const RESOLVED: Record<PocketFramework, Record<string, string>> = (() => {
  const root = new URL("../../", import.meta.url);
  const out: Record<PocketFramework, Record<string, string>> = {
    solid: {},
    "vue-vapor": {},
  };
  for (const [name, decl] of Object.entries(SUBPATHS)) {
    for (const fw of POCKET_FRAMEWORKS) {
      const rel = typeof decl.file === "string" ? decl.file : decl.file[fw];
      if (rel) out[fw][name] = fileURLToPath(new URL(rel, root));
    }
  }
  return out;
})();
const GENERATED_STYLES_PATH = fileURLToPath(
  new URL("../src/styles.generated.ts", import.meta.url),
);
/** The absolute path a relative import names; bare specifiers stay bare. */
function resolveImport(importer: string, specifier: string): string {
  if (!specifier.startsWith(".")) return specifier;
  const absolute = join(dirname(importer), specifier);
  return absolute.endsWith(".ts") ? absolute : `${absolute}.ts`;
}
const SOLID_DIRECTORY = compilerPackageDirectory("solid-js");
const VUE_VAPOR_RUNTIME_PATH = join(compilerPackageDirectory("vue"), "dist/vue.runtime-with-vapor.esm-browser.prod.js");
const SOLID_RUNTIME_PATH = join(SOLID_DIRECTORY, "dist/solid.js");
const SOLID_UNIVERSAL_RUNTIME_PATH = join(SOLID_DIRECTORY, "universal/dist/universal.js");
/** Versions whose code or output enters the bundle without a package.json
 *  import below: the Solid runtime, and the JSX plugin babel-preset-solid
 *  resolves from its own directory. */
const SOLID_RUNTIME_VERSION = packageVersion(SOLID_DIRECTORY);
const SOLID_JSX_PLUGIN_DIRECTORY = findPackageDirectory(
  "babel-plugin-jsx-dom-expressions",
  compilerPackageDirectory("babel-preset-solid"),
);
const SOLID_JSX_PLUGIN_VERSION = SOLID_JSX_PLUGIN_DIRECTORY ? packageVersion(SOLID_JSX_PLUGIN_DIRECTORY) : "absent";

const PACKAGE_NAME = "@pocketjs/framework";
// Content-addressed by compiler sources, dependency versions, path and source
// text, so checkouts, forks and installed frameworks share it safely.
const CACHE_DIR = join(pocketNexusCacheRoot(), "transforms") + "/";
const CACHE_VERSION = "3"; // manual backstop; compiler sources are hashed in below
const COMPILER_DIR = fileURLToPath(new URL("./", import.meta.url));

/**
 * Hash of this package's own compiler sources: transform behavior lives here,
 * and neither dependency versions nor input hashes cover it, so a warm cache
 * would otherwise serve output from the previous implementation.
 *
 * The set is walked from this file's own imports rather than hand-listed - a
 * literal list rots the moment a compiler module is added or split, which is
 * exactly the failure this key exists to prevent. Only `framework/compiler` is
 * in scope: everything under `framework/src` is a transform *input*, hashed as
 * it is transformed.
 */
async function hashCompilerSources(): Promise<string> {
  const scanner = new Bun.Transpiler({ loader: "ts" });
  const sources = new Map<string, string>();
  const pending = [new URL("./jsx-plugin.ts", import.meta.url)];
  while (pending.length > 0) {
    const url = pending.pop()!;
    const path = fileURLToPath(url);
    if (!path.startsWith(COMPILER_DIR)) continue;
    const name = path.slice(COMPILER_DIR.length);
    if (sources.has(name)) continue;
    const source = await Bun.file(url).text();
    sources.set(name, source);
    for (const { path } of scanner.scanImports(source)) {
      if (path.startsWith(".")) pending.push(new URL(path, url));
    }
  }
  const h = new Bun.CryptoHasher("sha256");
  for (const name of [...sources.keys()].sort()) h.update(name + "\0" + sources.get(name)! + "\0");
  return h.digest("hex");
}

let implementationHash: Promise<string> | undefined;

function compilerImplementationHash(): Promise<string> {
  return (implementationHash ??= hashCompilerSources());
}

const JSX_PARSER_OPTS: ParserOptions = { plugins: ["jsx"] };

const BANNED_SOLID_IMPORTS = new Set(["createResource", "useTransition", "startTransition"]);

// Per-framework identity. Module resolution is NOT here — it is derived
// from the SUBPATHS registry (framework/compiler/subpaths.ts) into RESOLVED
// above; rootPath/rendererPath are views into the same derivation.
export const FRAMEWORKS: Record<
  PocketFramework,
  {
    label: string;
    outputSuffix: string;
    rendererPath: string;
    rootPath: string;
  }
> = {
  solid: {
    ...FRAMEWORK_CHOICES["solid"],
    rendererPath: RESOLVED.solid.renderer,
    rootPath: RESOLVED.solid[""],
  },
  "vue-vapor": {
    ...FRAMEWORK_CHOICES["vue-vapor"],
    rendererPath: RESOLVED["vue-vapor"].renderer,
    rootPath: RESOLVED["vue-vapor"][""],
  },
};

function patchVaporHelperCode(code: string): string {
  return code.replace(
    `if (i && i.appContext.vapor && p === "__vapor") {
          return true;
        }
        return Reflect.get`,
    `if (i && i.appContext.vapor && p === "__vapor") {
          return true;
        }
        if (i && i.appContext.vapor && p === "inheritAttrs") {
          return false;
        }
        return Reflect.get`,
  );
}

const VAPOR_HELPERS = new Map([
  [propsHelperId, propsHelperCode],
  [vdomHelperId, vdomHelperCode],
  [vaporHelperId, patchVaporHelperCode(vaporHelperCode)],
  [ssrHelperId, ssrHelperCode],
]);


/** A string literal and where the source wrote it: 1-based line and column. */
export interface LiteralSite {
  literal: string;
  line: number;
  column: number;
  /** Whether the literal is the value of a JSX `class` attribute, or one branch of it. */
  inClass: boolean;
}

export interface TransformResult {
  /** ESM JS: JSX compiled for the selected framework. */
  code: string;
  /** Candidate class strings (deduped, in AST order). */
  classStrings: string[];
  /** Every codepoint appearing in any collected literal. */
  textCodepoints: Set<number>;
  /**
   * Each string literal in a `class` attribute, and each literal of two or
   * more words anywhere else, with its place in the file. The build reports
   * the ones that did not compile (tools/build.ts). Empty for a Vue SFC and
   * for a module a lowering rewrote: the collector's positions are then not
   * the file's.
   */
  literalSites: LiteralSite[];
}

interface Collected {
  classStrings: string[];
  textCodepoints: Set<number>;
  literalSites: LiteralSite[];
}

export type BuildFeatures = Readonly<Record<string, boolean>>;

/** Fold only calls proven to reference the public platform import. */
function makeFeatureFolder(features: BuildFeatures): PluginObj {
  return {
    name: "pocketjs-fold-features",
    visitor: {
      Program(program) {
        // Run before the collector's Program visitor so pass 1 and pass 2 see
        // the same target-specialized AST (Babel presets run after plugins).
        program.traverse({
          CallExpression(path) {
            if (path.node.arguments.length !== 1) return;
            const argument = path.node.arguments[0];
            if (argument?.type !== "StringLiteral") return;

            const callee = path.get("callee");
            if (!callee.isIdentifier()) return;
            const binding = path.scope.getBinding(callee.node.name);
            if (!binding?.path.isImportSpecifier()) return;
            const imported = binding.path.node.imported;
            const importedName = imported.type === "Identifier" ? imported.name : imported.value;
            const declaration = binding.path.parentPath;
            if (
              importedName !== "hasFeature" ||
              !declaration?.isImportDeclaration() ||
              declaration.node.source.value !== `${PACKAGE_NAME}/platform`
            ) return;

            path.replaceWith({ type: "BooleanLiteral", value: features[argument.value] === true });
          },
        });
      },
    },
  };
}

const PRIMITIVES_PATH = fileURLToPath(new URL("../src/primitives.ts", import.meta.url));
const COMPONENTS_PATH = RESOLVED.solid.components!;
const HOST_PRIMITIVE_NAMES = new Set(["View", "Text", "Image", "Sprite"]);
const HOST_SCALAR_PROPS = new Set(["class", "debugName", "src", "sprite", "focusable", "frameStep"]);
const SAFE_BINARY_OPS = new Set(["===", "!==", "==", "!=", "<", "<=", ">", ">="]);

/**
 * Drop redundant `memo(...)` wrappers that Solid's `transformCondition` emits
 * around pure-literal ternaries when dropping the memo boundary is semantically
 * transparent:
 *   1. Hoisted intrinsic `_$insert(el, (() => { var _c$ = _$memo(() => cond); return () => _c$() ? a : b; })())`
 *   2. Verified PocketJS host primitive getters (`View`, `Text`, `Image`, `Sprite`)
 *      for `children` (isolated `insert` effect) or scalar primitive props
 *      (`class`, `debugName`, `src`, `sprite`, `focusable`, `frameStep`) when no
 *      sibling non-scalar dynamic getter (e.g. `style`, `onPress`) or spread shares
 *      `spreadProps`'s effect (and excluding `<Text resource={...}>`).
 *
 * Every leaf must be a pure primitive literal (`string`, `number`, `-number`,
 * `boolean`, `null`), and every condition — outer and nested — must be a cheap
 * side-effect-free expression (identifier, non-computed member chain, zero-arg
 * accessor call, `!`, `&&`/`||`, or comparison over those and pure literals).
 * Runs in `Program.exit` after `babel-preset-solid`, preserving custom components,
 * `/* @once *\/` markers, expensive tests, and memo gating on dynamic branches.
 */
function makeSolidLiteralConditionalPlugin(): PluginObj {
  const isPureLiteralLeaf = (node: t.Node): boolean =>
    t.isStringLiteral(node) ||
    t.isNumericLiteral(node) ||
    t.isBooleanLiteral(node) ||
    t.isNullLiteral(node) ||
    (t.isUnaryExpression(node, { operator: "-", prefix: true }) && t.isNumericLiteral(node.argument));

  const isSimpleRef = (node: t.Node): boolean =>
    t.isIdentifier(node) ||
    (t.isMemberExpression(node) && !node.computed && isSimpleRef(node.object));

  const isSafeAtom = (node: t.Node): boolean =>
    isSimpleRef(node) ||
    (t.isCallExpression(node) && node.arguments.length === 0 && isSimpleRef(node.callee));

  const isSafeCondition = (node: t.Node): boolean => {
    if (isSafeAtom(node)) return true;
    if (t.isUnaryExpression(node, { operator: "!", prefix: true })) {
      return isSafeCondition(node.argument);
    }
    if (t.isLogicalExpression(node) && (node.operator === "&&" || node.operator === "||")) {
      return isSafeCondition(node.left) && isSafeCondition(node.right);
    }
    if (t.isBinaryExpression(node) && SAFE_BINARY_OPS.has(node.operator)) {
      return (
        (isSafeAtom(node.left) || isPureLiteralLeaf(node.left)) &&
        (isSafeAtom(node.right) || isPureLiteralLeaf(node.right))
      );
    }
    return false;
  };

  const unwrapDoubleNeg = (expr: t.Expression): t.Expression =>
    t.isUnaryExpression(expr, { operator: "!", prefix: true }) &&
    t.isUnaryExpression(expr.argument, { operator: "!", prefix: true })
      ? expr.argument.argument
      : expr;

  const memoArg = (node: t.Node | null | undefined, memoName: string): t.Expression | undefined => {
    if (
      !node ||
      !t.isCallExpression(node) ||
      !t.isIdentifier(node.callee, { name: memoName }) ||
      node.arguments.length !== 1
    ) {
      return undefined;
    }
    const arg = node.arguments[0];
    return t.isArrowFunctionExpression(arg) && arg.params.length === 0 && t.isExpression(arg.body)
      ? unwrapDoubleNeg(arg.body)
      : undefined;
  };

  const unwrapMemoCall = (node: t.Node, memoName: string): t.Expression | undefined =>
    t.isCallExpression(node) && node.arguments.length === 0
      ? memoArg(node.callee, memoName)
      : undefined;

  const isPureLiteralTree = (node: t.Node, memoName: string): boolean => {
    if (isPureLiteralLeaf(node)) return true;
    if (!t.isConditionalExpression(node)) return false;
    const test = unwrapMemoCall(node.test, memoName) ?? node.test;
    return (
      isSafeCondition(test) &&
      isPureLiteralTree(node.consequent, memoName) &&
      isPureLiteralTree(node.alternate, memoName)
    );
  };

  const unwrapMemoTests = (node: t.Node, memoName: string): boolean => {
    if (!t.isConditionalExpression(node)) return false;
    let changed = false;
    const unwrapped = unwrapMemoCall(node.test, memoName);
    if (unwrapped) {
      node.test = unwrapped;
      changed = true;
    }
    if (unwrapMemoTests(node.consequent, memoName)) changed = true;
    if (unwrapMemoTests(node.alternate, memoName)) changed = true;
    return changed;
  };

  const staticPropKey = (prop: t.ObjectProperty | t.ObjectMethod): string | undefined => {
    if (t.isStringLiteral(prop.key)) return prop.key.value;
    if (!prop.computed && t.isIdentifier(prop.key)) return prop.key.name;
    return undefined;
  };

  const isHostPrimitiveSource = (source: string, filename: string | undefined): boolean => {
    if (source === `${PACKAGE_NAME}/components` || source === `${PACKAGE_NAME}/solid/components`) {
      return true;
    }
    if (filename && source.startsWith(".")) {
      const resolved = resolveImport(filename, source);
      return resolved === COMPONENTS_PATH || resolved === PRIMITIVES_PATH;
    }
    return source === COMPONENTS_PATH || source === PRIMITIVES_PATH;
  };

  return {
    name: "pocketjs-solid-literal-conditionals",
    visitor: {
      Program: {
        exit(program, state) {
          let memoName: string | undefined;
          let memoSpec: { remove: () => void } | undefined;
          let memoDecl: { node: t.ImportDeclaration; remove: () => void } | undefined;
          let insertName: string | undefined;
          let createComponentName: string | undefined;
          for (const stmt of program.get("body")) {
            if (!stmt.isImportDeclaration() || stmt.node.source.value !== RENDERER_SOLID_PATH) continue;
            for (const spec of stmt.get("specifiers")) {
              if (!spec.isImportSpecifier() || !t.isIdentifier(spec.node.imported)) continue;
              const imported = spec.node.imported.name;
              if (imported === "memo") {
                memoName = spec.node.local.name;
                memoSpec = spec;
                memoDecl = stmt;
              } else if (imported === "insert") {
                insertName = spec.node.local.name;
              } else if (imported === "createComponent") {
                createComponentName = spec.node.local.name;
              }
            }
          }
          if (!memoName) return;

          const filename = state.filename ?? undefined;
          let changed = false;
          program.traverse({
            CallExpression(path) {
              // 1. Hoisted intrinsic host insert:
              //    `_$insert(el, (() => { var _c$ = _$memo(() => cond); return () => _c$() ? a : b; })())`
              if (
                insertName &&
                t.isIdentifier(path.node.callee, { name: insertName }) &&
                path.node.arguments.length >= 2
              ) {
                const valuePath = path.get("arguments.1");
                if (
                  !Array.isArray(valuePath) &&
                  valuePath.isCallExpression() &&
                  valuePath.node.arguments.length === 0 &&
                  t.isArrowFunctionExpression(valuePath.node.callee)
                ) {
                  const callee = valuePath.node.callee;
                  if (
                    callee.params.length === 0 &&
                    t.isBlockStatement(callee.body) &&
                    callee.body.body.length === 2
                  ) {
                    const [decl, ret] = callee.body.body;
                    if (t.isVariableDeclaration(decl) && decl.declarations.length === 1) {
                      const declarator = decl.declarations[0]!;
                      if (!t.isIdentifier(declarator.id)) return;
                      const cond = memoArg(declarator.init, memoName!);
                      if (
                        cond &&
                        isSafeCondition(cond) &&
                        t.isReturnStatement(ret) &&
                        t.isArrowFunctionExpression(ret.argument) &&
                        ret.argument.params.length === 0 &&
                        t.isConditionalExpression(ret.argument.body)
                      ) {
                        const body = ret.argument.body;
                        if (
                          t.isCallExpression(body.test) &&
                          body.test.arguments.length === 0 &&
                          t.isIdentifier(body.test.callee, { name: declarator.id.name }) &&
                          isPureLiteralTree(body.consequent, memoName!) &&
                          isPureLiteralTree(body.alternate, memoName!)
                        ) {
                          body.test = cond;
                          unwrapMemoTests(body.consequent, memoName!);
                          unwrapMemoTests(body.alternate, memoName!);
                          valuePath.replaceWith(ret.argument);
                          changed = true;
                        }
                      }
                    }
                  }
                }
                return;
              }

              // 2. Verified PocketJS host primitive component getters:
              //    `_$createComponent(View|Text|Image|Sprite, { get prop() { return cond ? a : b; } })`
              if (
                !createComponentName ||
                !t.isIdentifier(path.node.callee, { name: createComponentName }) ||
                path.node.arguments.length < 2
              ) {
                return;
              }
              const [compArg, propsArg] = path.node.arguments;
              if (!t.isIdentifier(compArg) || !t.isObjectExpression(propsArg)) return;
              const binding = path.scope.getBinding(compArg.name);
              if (!binding?.path.isImportSpecifier()) return;
              const imported = binding.path.node.imported;
              const importedName = imported.type === "Identifier" ? imported.name : imported.value;
              const declaration = binding.path.parentPath;
              if (
                !HOST_PRIMITIVE_NAMES.has(importedName) ||
                !declaration?.isImportDeclaration() ||
                !isHostPrimitiveSource(declaration.node.source.value, filename)
              ) {
                return;
              }

              // `<Text resource={...}>` enters ResourceBoundary and recreates style objects.
              if (
                importedName === "Text" &&
                propsArg.properties.some(
                  p => !t.isSpreadElement(p) && staticPropKey(p) === "resource",
                )
              ) {
                return;
              }

              // `spreadProps` shares one `createRenderEffect` across dynamic non-children/non-ref
              // props. Only unwrap scalar primitive getters when no non-scalar dynamic getter
              // (such as `style` or `onPress`) or spread shares that effect.
              const hasSharedNonScalarDynamic = propsArg.properties.some(p => {
                if (t.isSpreadElement(p)) return true;
                if (!t.isObjectMethod(p) || p.kind !== "get") return false;
                const key = staticPropKey(p);
                return key !== "children" && key !== "ref" && (!key || !HOST_SCALAR_PROPS.has(key));
              });

              for (const prop of propsArg.properties) {
                if (!t.isObjectMethod(prop) || prop.kind !== "get") continue;
                const key = staticPropKey(prop);
                const eligible =
                  key === "children" ||
                  (!hasSharedNonScalarDynamic && key !== undefined && HOST_SCALAR_PROPS.has(key));
                if (!eligible) continue;
                if (prop.body.body.length !== 1) continue;
                const ret = prop.body.body[0];
                if (!t.isReturnStatement(ret) || !t.isConditionalExpression(ret.argument)) continue;
                if (!isPureLiteralTree(ret.argument, memoName!)) continue;
                if (unwrapMemoTests(ret.argument, memoName!)) {
                  changed = true;
                }
              }
            },
          });

          if (changed) {
            program.scope.crawl();
            if (program.scope.getBinding(memoName)?.references === 0) {
              memoSpec?.remove();
              if (memoDecl && memoDecl.node.specifiers.length === 0) memoDecl.remove();
            }
          }
        },
      },
    },
  };
}

function makeCollector(out: Collected, framework: PocketFramework): PluginObj {
  const seen = new Set<string>();
  const add = (s: string) => {
    if (!s) return;
    for (const ch of s) out.textCodepoints.add(ch.codePointAt(0)!);
    if (!seen.has(s)) {
      seen.add(s);
      out.classStrings.push(s);
    }
  };
  // The literals a `class` attribute holds: its string value, or the string
  // branches of the ternaries and `&&` / `||` / `??` chains in its expression.
  const classNodes = new Set<object>();
  const markClass = (node: { type: string } | null | undefined): void => {
    if (!node) return;
    const n = node as unknown as Record<string, { type: string }>;
    switch (node.type) {
      case "StringLiteral":
      case "TemplateLiteral":
        classNodes.add(node);
        return;
      case "JSXExpressionContainer":
      case "ParenthesizedExpression":
      case "TSAsExpression":
      case "TSSatisfiesExpression":
      case "TSNonNullExpression":
        return markClass(n.expression);
      case "ConditionalExpression":
        markClass(n.consequent);
        return markClass(n.alternate);
      case "LogicalExpression":
        markClass(n.left);
        return markClass(n.right);
    }
  };
  const site = (node: object, literal: string, loc: { start: { line: number; column: number } } | null | undefined): void => {
    const inClass = classNodes.has(node);
    // Outside a class attribute one word says nothing: it compiles or it is ordinary text.
    if (!loc || literal.trim() === "" || (!inClass && !/\S\s+\S/.test(literal))) return;
    out.literalSites.push({ literal, line: loc.start.line, column: loc.start.column + 1, inClass });
  };
  return {
    name: "pocketjs-collect",
    visitor: {
      Program: {
        enter(program) {
          // First, so every literal below knows whether a class attribute holds it.
          program.traverse({
            JSXAttribute(path) {
              const name = path.node.name;
              if (name.type === "JSXIdentifier" && name.name === "class") markClass(path.node.value);
            },
          });
          program.traverse({
            StringLiteral(path) {
              add(path.node.value);
              site(path.node, path.node.value, path.node.loc);
            },
            TemplateLiteral(path) {
              for (const q of path.node.quasis) add(q.value.cooked ?? q.value.raw);
              if (path.node.expressions.length === 0 && path.node.quasis.length === 1) {
                const quasi = path.node.quasis[0]!;
                site(path.node, quasi.value.cooked ?? quasi.value.raw, path.node.loc);
              }
            },
            JSXText(path) {
              const raw = path.node.extra?.raw;
              // The parser normalizes CRLF to LF in node.value while
              // extra.raw keeps the source bytes — line endings are not
              // entities, so compare like-for-like (CRLF checkouts must
              // build exactly like LF ones).
              if (typeof raw === "string" && raw.replace(/\r\n/g, "\n") !== path.node.value) {
                throw path.buildCodeFrameError(
                  "PocketJS: HTML entities in JSX text are not decoded by the JSX renderer - " +
                    'write the literal character (é, ♥) or a string expression {"\\u00e9"} instead.',
                );
              }
              add(path.node.value);
            },
            JSXAttribute(path) {
              const name = path.node.name;
              if (name.type === "JSXIdentifier" && name.name === "classList") {
                throw path.buildCodeFrameError(
                  "PocketJS: `classList` is not supported (v1). Use ternaries of FULL class literals: " +
                    'class={cond() ? "p-2 bg-red-500" : "p-2 bg-slate-700"}',
                );
              }
              if (name.type === "JSXIdentifier" && name.name === "class") {
                const v = path.node.value;
                if (
                  v?.type === "JSXExpressionContainer" &&
                  v.expression.type === "TemplateLiteral" &&
                  v.expression.expressions.length > 0
                ) {
                  throw path.buildCodeFrameError(
                    "PocketJS: template-interpolated class fragments are not supported (v1). " +
                      "Styles compile at build time - use ternaries of FULL literals.",
                  );
                }
              }
            },
            ImportDeclaration(path) {
              if (framework !== "solid") return;
              const src = path.node.source.value;
              if (src !== "solid-js" && !src.startsWith("solid-js/")) return;
              for (const spec of path.node.specifiers) {
                if (spec.type !== "ImportSpecifier") continue;
                const imported =
                  spec.imported.type === "Identifier" ? spec.imported.name : spec.imported.value;
                if (BANNED_SOLID_IMPORTS.has(imported)) {
                  throw path.buildCodeFrameError(
                    `PocketJS: solid-js \`${imported}\` is not supported - the PSP QuickJS host has no ` +
                      "scheduler (no setTimeout/queueMicrotask-driven transitions). Use signals + " +
                      "createEffect, or animate() for motion.",
                  );
                }
              }
            },
          });
        },
      },
    },
  };
}

async function hashKey(
  path: string,
  src: string,
  framework: PocketFramework,
  features: BuildFeatures | undefined,
): Promise<string> {
  const h = new Bun.CryptoHasher("sha256");
  h.update(
    CACHE_VERSION +
      "\0" +
      (await compilerImplementationHash()) +
      "\0" +
      framework +
      "\0" +
      solidPresetPkg.version +
      "\0" +
      SOLID_JSX_PLUGIN_VERSION +
      "\0" +
      SOLID_RUNTIME_VERSION +
      "\0" +
      compilerSfcPkg.version +
      "\0" +
      vuePkg.version +
      "\0" +
      vueJsxVaporPkg.version +
      "\0" +
      babelCorePkg.version +
      "\0" +
      tsPresetPkg.version +
      "\0" +
      FRAMEWORKS[framework].rendererPath +
      "\0" +
      (features === undefined
        ? "dynamic"
        : JSON.stringify(
            Object.entries(features).sort(([left], [right]) => left.localeCompare(right)),
          )) +
      "\0" +
      path +
      "\0",
  );
  h.update(src);
  return h.digest("hex");
}

interface CacheEntry {
  code: string;
  classStrings: string[];
  textCodepoints: number[];
  literalSites: LiteralSite[];
}

function resolvePackageSubpath(spec: string): string | null {
  if (spec === PACKAGE_NAME) return "";
  if (spec.startsWith(PACKAGE_NAME + "/")) return spec.slice(PACKAGE_NAME.length + 1);
  return null;
}

/**
 * Resolve an `@pocketjs/framework[/…]` import to a module file, or null to
 * let Bun's package.json resolution (or an error) take over. A framework
 * prefix (`vue-vapor/audio`) pins that framework's view; a bare subpath
 * resolves through the ACTIVE framework — both are lookups into the same
 * SUBPATHS-derived table, so the registry is the only authority.
 */
export function packagePath(spec: string, framework: PocketFramework): string | null {
  const subpath = resolvePackageSubpath(spec);
  if (subpath === null) return null;
  for (const fw of POCKET_FRAMEWORKS) {
    if (subpath === fw) return uiDomain(spec, "", RESOLVED[fw][""] ?? null);
    if (subpath.startsWith(fw + "/")) {
      const bare = subpath.slice(fw.length + 1);
      return RESOLVED[fw][subpath] !== undefined
        ? uiDomain(spec, subpath, RESOLVED[fw][subpath])
        : uiDomain(spec, bare, RESOLVED[fw][bare] ?? null);
    }
  }
  return uiDomain(spec, subpath, RESOLVED[framework][subpath] ?? null);
}

/** This compiler builds the UI bundle: a registry row another domain owns is
 *  an error here, not a fallthrough to package.json resolution. */
function uiDomain(spec: string, name: string, path: string | null): string | null {
  const decl = SUBPATHS[name];
  if (decl && !resolvesIn(decl, "ui")) {
    throw new Error(`UI domain cannot import ${spec}: the subpath resolves only in the worker domain (app.worker.entry)`);
  }
  return path;
}

/** The framework's own directory. An application install places it under
 *  `node_modules/@pocketjs/framework`; its sources still compile as
 *  framework sources. */
const FRAMEWORK_ROOT = fileURLToPath(new URL("../../", import.meta.url)).replace(/\\/g, "/");

/** A file of a third-party package. Inside the framework directory that is a
 *  path through the framework's own `node_modules` (a checkout); elsewhere,
 *  any path through `node_modules`. Bun reports native paths (`\` separators
 *  on Windows); normalize before matching. */
function isNodeModuleFile(path: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  return normalized.startsWith(FRAMEWORK_ROOT)
    ? normalized.slice(FRAMEWORK_ROOT.length).includes("node_modules/")
    : normalized.includes("/node_modules/");
}

export function frameworkVariantPath(path: string, framework: PocketFramework): string {
  if (framework === "solid" || isNodeModuleFile(path) || path.endsWith(".d.ts")) return path;
  const variant = path.replace(/(\.tsx?)$/, `${FRAMEWORKS[framework].outputSuffix}$1`);
  return variant !== path && existsSync(variant) ? variant : path;
}

function transformOptions(framework: PocketFramework) {
  if (framework === "solid") {
    return {
      presets: [
        [solidPreset, { generate: "universal", moduleName: FRAMEWORKS.solid.rendererPath }],
        [tsPreset, {}],
      ],
      parserOpts: JSX_PARSER_OPTS,
    };
  }
  return {
    presets: [[tsPreset, {}]],
    parserOpts: JSX_PARSER_OPTS,
  };
}

/** Rewrites a module before the framework transform. The MicroTS tests pass
 *  the lowering that gives a guest the semantics of the generated Rust
 *  (microts/compiler/aot-reference.ts); a shipped guest has none. */
export type SourceLowering = (source: string, path: string, entry?: string) => { source: string; classes?: readonly string[]; cache?: boolean };

export async function transformFile(
  path: string,
  src: string,
  framework: PocketFramework,
  options: { features?: BuildFeatures; entry?: string; lower?: SourceLowering } = {},
): Promise<TransformResult> {
  const isVueSfc = path.endsWith(".vue");
  if (isVueSfc && framework !== "vue-vapor") {
    throw new Error(
      `PocketJS: ${path} is a Vue SFC and requires framework \"vue-vapor\" ` +
        `(set app.framework in pocket.host.config.ts or pass --framework=vue-vapor)`,
    );
  }
  const written = src;
  const lowered = options.lower?.(src, path, options.entry);
  if (lowered) src = lowered.source;
  else src = transformModelTasks(src, path, framework) ?? src;
  // A lowering above rewrote the text, so the collector's positions are not the file's.
  const positionsHold = src === written;
  const key = await hashKey(path, src, framework, options.features);
  const cacheFile = CACHE_DIR + key + ".json";
  const cached = (await Bun.file(cacheFile).json().catch(() => null)) as CacheEntry | null;
  // SFC output also depends on imported props and declaration modules. Their
  // contents are outside this per-file hash, including on pure child views.
  if (!isVueSfc && lowered?.cache !== false && cached && typeof cached.code === "string") {
    return {
      code: cached.code,
      classStrings: cached.classStrings,
      textCodepoints: new Set(cached.textCodepoints),
      literalSites: cached.literalSites ?? [],
    };
  }

  if (isVueSfc) {
    const result = compileVueSfc(src, path, { stripTypes: true });
    const collected: Collected = { classStrings: [], textCodepoints: new Set(), literalSites: [] };
    const transformed = await transformAsync(result.code, {
      filename: path,
      presets: [],
      parserOpts: JSX_PARSER_OPTS,
      plugins: [
        ...(options.features === undefined ? [] : [makeFeatureFolder(options.features)]),
        makeCollector(collected, framework),
      ],
      babelrc: false,
      configFile: false,
      sourceMaps: false,
    });
    if (!transformed?.code && transformed?.code !== "") {
      throw new Error(`PocketJS Vue SFC transform produced no output for ${path}`);
    }
    const entry: CacheEntry = {
      code: transformed.code!,
      classStrings: collected.classStrings,
      textCodepoints: [...collected.textCodepoints],
      // The collector read compiled SFC output: its positions are not the file's.
      literalSites: [],
    };
    await Bun.write(cacheFile, JSON.stringify(entry));
    return {
      code: entry.code,
      classStrings: entry.classStrings,
      textCodepoints: new Set(entry.textCodepoints),
      literalSites: [],
    };
  }

  const collected: Collected = { classStrings: [...lowered?.classes ?? []], textCodepoints: new Set(), literalSites: [] };
  const opts = transformOptions(framework);
  const plugins = [
    ...(options.features === undefined ? [] : [makeFeatureFolder(options.features)]),
    makeCollector(collected, framework),
    ...(framework === "solid" ? [makeSolidLiteralConditionalPlugin()] : []),
  ];
  let res;
  if (framework === "vue-vapor") {
    await transformAsync(src, {
      filename: path,
      presets: opts.presets,
      parserOpts: opts.parserOpts,
      plugins,
      babelrc: false,
      configFile: false,
      sourceMaps: false,
    });
    const vapor = transformVueJsxVapor(src, path, {}, false, false, false);
    res = await transformAsync(vapor.code, {
      filename: path,
      presets: opts.presets,
      parserOpts: opts.parserOpts,
      plugins: options.features === undefined ? [] : [makeFeatureFolder(options.features)],
      babelrc: false,
      configFile: false,
      sourceMaps: false,
    });
  } else {
    res = await transformAsync(src, {
      filename: path,
      presets: opts.presets,
      parserOpts: opts.parserOpts,
      plugins,
      babelrc: false,
      configFile: false,
      sourceMaps: false,
    });
  }
  if (!res?.code && res?.code !== "") {
    throw new Error(`PocketJS transform produced no output for ${path}`);
  }

  const entry: CacheEntry = {
    code: res.code!,
    classStrings: collected.classStrings,
    textCodepoints: [...collected.textCodepoints],
    literalSites: positionsHold ? collected.literalSites : [],
  };
  await Bun.write(cacheFile, JSON.stringify(entry));
  return { code: entry.code, classStrings: entry.classStrings, textCodepoints: collected.textCodepoints, literalSites: entry.literalSites };
}

export function jsxPlugin(
  framework: PocketFramework,
  opts: {
    entry?: string;
    features?: BuildFeatures;
    generatedStyles?: string;
    /** `app.alias`: package specifiers resolved as others, from the entry's directory. */
    alias?: Readonly<Record<string, string>>;
    lower?: SourceLowering;
    previews?: ModelPreviews;
  } = {},
): BunPlugin {
  return {
    name: `pocketjs-${framework}-jsx`,
    setup(build) {
      const declarationMocks = new Map<string, string>();
      // External applications may have their own node_modules. Resolve both
      // sides of the renderer boundary to PocketJS's browser-mode Solid copy,
      // otherwise identical packages at different paths form two reactive
      // ownership domains and lifecycle hooks silently stop crossing it.
      build.onResolve({ filter: /^solid-js$/ }, () => ({
        path: SOLID_RUNTIME_PATH,
      }));
      build.onResolve({ filter: /^solid-js\/universal$/ }, () => ({
        path: SOLID_UNIVERSAL_RUNTIME_PATH,
      }));
      // app.alias: one module for a specifier wherever it is imported, the
      // application's dependencies included (three's addons import "three").
      for (const [from, to] of Object.entries(opts.alias ?? {})) {
        const base = opts.entry ? dirname(opts.entry) : process.cwd();
        const filter = new RegExp(`^${from.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`);
        build.onResolve({ filter }, () => ({ path: Bun.resolveSync(to, base) }));
      }
      // The framework's style table is this build's, served from memory:
      // nothing is written into the framework directory, which an installed
      // framework may not allow, and concurrent builds share nothing. A
      // plugin user without a table bundles the committed empty one.
      if (opts.generatedStyles !== undefined) {
        const generatedStyles = opts.generatedStyles;
        build.onResolve({ filter: /(?:^|\/)styles\.generated(?:\.ts)?$/ }, (args) =>
          resolveImport(args.importer, args.path) === GENERATED_STYLES_PATH
            ? { path: GENERATED_STYLES_PATH, namespace: "pocketjs-generated-styles" }
            : undefined,
        );
        build.onLoad({ filter: /.*/, namespace: "pocketjs-generated-styles" }, () => ({
          contents: generatedStyles,
          loader: "ts",
        }));
      }
      build.onResolve({ filter: /^@pocketjs\/framework(?:\/.*)?$/ }, (args) => {
        const path = packagePath(args.path, framework);
        return path ? { path } : undefined;
      });
      const preview = (importer: string, specifier: string) => {
        const found = opts.previews?.resolve(importer, specifier, opts.entry);
        if (!found) return;
        declarationMocks.set(found.path, found.code);
        return { path: found.path, namespace: "model-declarations" };
      };
      build.onLoad({ filter: /.*/, namespace: "model-declarations" }, args => ({ contents: declarationMocks.get(args.path)!, loader: "js", resolveDir: fileURLToPath(new URL(".", import.meta.url)) }));
      if (framework === "solid") {
        build.onResolve({ filter: /^\.{1,2}\// }, args => {
          const path = resolveModelPath(args.importer, args.path);
          return path ? { path } : preview(args.importer, args.path);
        });
      }
      if (framework !== "solid") {
        build.onResolve({ filter: /^\.{1,2}\// }, (args) => {
          if (framework === "vue-vapor") {
            const found = preview(args.importer, args.path);
            if (found) return found;
          }
          let resolved: string;
          try {
            resolved = Bun.resolveSync(args.path, args.resolveDir);
          } catch {
            return undefined;
          }
          const variant = frameworkVariantPath(resolved, framework);
          return variant !== resolved ? { path: variant } : undefined;
        });
      }
      if (framework === "vue-vapor") {
        build.onResolve({ filter: /^vue$/ }, () => ({ path: VUE_VAPOR_RUNTIME_PATH }));
        build.onLoad({ filter: /vue\.runtime-with-vapor\.esm-browser\.prod\.js$/ }, async args => ({ contents: exposeVaporFrameFlush(await Bun.file(args.path).text()), loader: "js" }));
        build.onResolve({ filter: /^\/vue-jsx-vapor\/(?:props|vdom|vapor|ssr)$/ }, (args) => ({
          path: args.path,
          namespace: "vue-vapor-helper",
        }));
        build.onLoad({ filter: /.*/, namespace: "vue-vapor-helper" }, (args) => {
          const contents = VAPOR_HELPERS.get(args.path);
          if (!contents) return undefined;
          return { contents, loader: "js" };
        });
      }
      build.onLoad({ filter: /\.tsx?$/ }, async (args) => {
        if (isNodeModuleFile(args.path) || args.path.endsWith(".d.ts")) return undefined;
        let src = await Bun.file(args.path).text();
        if (framework === "vue-vapor" && args.path === opts.entry) {
          src = `import "@pocketjs/framework/prelude";\n${src}`;
        }
        const { code } = await transformFile(args.path, src, framework, { features: opts.features, entry: opts.entry, lower: opts.lower });
        return { contents: code, loader: "js" };
      });
      build.onLoad({ filter: /\.vue$/ }, async (args) => {
        const src = await Bun.file(args.path).text();
        const { code } = await transformFile(args.path, src, framework, { features: opts.features, entry: opts.entry, lower: opts.lower });
        return { contents: code, loader: "js" };
      });
    },
  };
}
