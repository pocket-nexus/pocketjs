// Type predicates the compiler cannot prove.
//
// The checker believes the declared type of a predicate (`shape is Circle`, `asserts x is
// T`, `asserts x`) without a look at the body. A narrowing that can rest on such a word is
// a `narrow` with the proof "claim", which is tested where the value is used. The test is
// at the use and not after the call: a predicate that answers "no" for a value of its type
// is wrong only where the other branch uses the narrowed value.
//
// A predicate is proven when its body is one returned expression of tests of the
// discriminant, of a literal or of presence, and the expression answers, for each member
// of the parameter's type, what the declared type states for it.
import ts from "typescript";
import { skipParens } from "./exprs-kit.ts";
import { literalValueOf } from "./types-literal.ts";

type Truth = boolean | null;
type Body = ts.FunctionLikeDeclaration & { readonly body: ts.Node };
/** What a test is about: the parameter, as one member of its type. */
interface Subject {
  readonly parameter: ts.Symbol;
  readonly member: ts.Type;
}

export class PredicateClaims {
  /** The variables whose narrowings can rest on an unproven predicate, by file. */
  private readonly roots = new Map<ts.SourceFile, ReadonlySet<ts.Symbol>>();
  /** The functions in examination. One that depends on itself is not proven. */
  private readonly open = new Set<ts.Node>();

  constructor(private readonly checker: ts.TypeChecker) {}

  /** The proof of a narrowing by control flow of the value `at` reads. */
  proofAt(at: ts.Node): "flow" | "claim" {
    const root = rootOf(at);
    if (ts.isCallExpression(root)) return this.hasClaimingCallback(root) ? "claim" : "flow";
    if (!ts.isIdentifier(root) && root.kind !== ts.SyntaxKind.ThisKeyword) return "flow";
    const symbol = this.checker.getSymbolAtLocation(root);
    return symbol !== undefined && this.rootsIn(at.getSourceFile()).has(symbol) ? "claim" : "flow";
  }

  private rootsIn(file: ts.SourceFile): ReadonlySet<ts.Symbol> {
    const known = this.roots.get(file);
    if (known !== undefined) return known;
    const found = new Set<ts.Symbol>();
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) for (const subject of this.claimedBy(node)) this.addNames(subject, found);
      ts.forEachChild(node, visit);
    };
    visit(file);
    this.roots.set(file, found);
    return found;
  }

  private addNames(node: ts.Node, found: Set<ts.Symbol>): void {
    const symbol = ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword ? this.checker.getSymbolAtLocation(node) : undefined;
    if (symbol !== undefined) found.add(symbol);
    ts.forEachChild(node, (child) => this.addNames(child, found));
  }

  /** The expressions whose narrowing by this call has no proof. */
  private claimedBy(call: ts.CallExpression): readonly ts.Node[] {
    const signature = this.checker.getResolvedSignature(call);
    const predicate = signature && this.checker.getTypePredicateOfSignature(signature);
    if (signature === undefined || predicate === undefined || this.isProvenCall(call, signature, predicate)) return [];
    if (predicate.kind === ts.TypePredicateKind.This || predicate.kind === ts.TypePredicateKind.AssertsThis) {
      const callee = skipParens(call.expression);
      return ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee) ? [callee.expression] : [];
    }
    const argument = call.arguments[predicate.parameterIndex];
    return argument === undefined ? [] : [argument];
  }

  private isProvenCall(call: ts.CallExpression, signature: ts.Signature, predicate: ts.TypePredicate): boolean {
    const { declaration } = signature;
    if (declaration === undefined || predicate.parameterIndex === undefined) return false;
    const parameter = signature.parameters[predicate.parameterIndex];
    if (parameter === undefined) return false;
    return this.isProven(declaration, predicate, this.checker.getTypeOfSymbolAtLocation(parameter, call));
  }

  /** Whether an argument of the call is a predicate without a proof, from which the result of the call has its type (`filter`, `find`). */
  private hasClaimingCallback(call: ts.CallExpression): boolean {
    const { checker } = this;
    const signature = checker.getResolvedSignature(call);
    return call.arguments.some((argument, i) => {
      const parameter = signature?.parameters[i];
      const [asked] = parameter === undefined ? [] : checker.getTypeOfSymbolAtLocation(parameter, call).getCallSignatures();
      const predicate = asked && checker.getTypePredicateOfSignature(asked);
      const value = asked?.parameters[predicate?.parameterIndex ?? 0];
      if (predicate === undefined || value === undefined) return false;
      const [given] = checker.getTypeAtLocation(argument).getCallSignatures();
      return given?.declaration === undefined || !this.isProven(given.declaration, predicate, checker.getTypeOfSymbolAtLocation(value, call));
    });
  }

  // ----------------------------------------------------------------------------------
  // Proofs
  // ----------------------------------------------------------------------------------

  /** Whether the function answers, for each member of `from`, what the predicate states. */
  private isProven(declaration: ts.SignatureDeclaration | ts.JSDocSignature, predicate: ts.TypePredicate, from: ts.Type): boolean {
    if (!hasBody(declaration) || predicate.parameterIndex === undefined || this.open.has(declaration)) return false;
    const name = declaration.parameters[predicate.parameterIndex]?.name;
    const parameter = name && this.checker.getSymbolAtLocation(name);
    if (parameter === undefined) return false;
    this.open.add(declaration);
    try {
      const { type } = predicate;
      // `asserts condition`: the condition itself is the fact.
      if (type === undefined) return isThrowWhen(declaration, (test) => negated(test) !== null && this.isParameter(negated(test) ?? test, parameter));
      const isMember = (member: ts.Type): boolean => this.checker.isTypeAssignableTo(member, type);
      const answers = (test: ts.Expression, yes: boolean): boolean => membersOf(from).every((member) => this.answer(test, { parameter, member }) === (isMember(member) === yes));
      if (predicate.kind === ts.TypePredicateKind.AssertsIdentifier) return isThrowWhen(declaration, (test) => answers(test, false));
      const result = returnedBy(declaration);
      if (result === null) return false;
      // The checker has derived the predicate from the body, and can have believed another predicate there.
      return answers(result, true) || (declaration.type === undefined && !this.believes(result));
    } finally {
      this.open.delete(declaration);
    }
  }

  private believes(node: ts.Node): boolean {
    return (ts.isCallExpression(node) && this.claimedBy(node).length > 0) || (ts.forEachChild(node, (child) => this.believes(child) || undefined) ?? false);
  }

  /** The value of the test for a subject, where it follows from the type of the subject. */
  private answer(node: ts.Expression, subject: Subject): Truth {
    const test = skipParens(node);
    if (test.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (test.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isPrefixUnaryExpression(test) && test.operator === ts.SyntaxKind.ExclamationToken) {
      const inner = this.answer(test.operand, subject);
      return inner === null ? null : !inner;
    }
    if (ts.isCallExpression(test)) return this.answerOfCall(test, subject);
    if (!ts.isBinaryExpression(test)) return this.isParameter(test, subject.parameter) ? truthinessOf(subject.member) : null;
    const { left, right } = test;
    switch (test.operatorToken.kind) {
      case ts.SyntaxKind.AmpersandAmpersandToken: {
        const first = this.answer(left, subject);
        const second = first === false ? false : this.answer(right, subject);
        return second === false ? false : first === null ? null : second;
      }
      case ts.SyntaxKind.BarBarToken: {
        const first = this.answer(left, subject);
        const second = first === true ? true : this.answer(right, subject);
        return second === true ? true : first === null ? null : second;
      }
      case ts.SyntaxKind.EqualsEqualsEqualsToken:
        return this.areEqual(left, right, subject, false);
      case ts.SyntaxKind.EqualsEqualsToken:
        return this.areEqual(left, right, subject, true);
      case ts.SyntaxKind.ExclamationEqualsEqualsToken:
      case ts.SyntaxKind.ExclamationEqualsToken: {
        const equal = this.areEqual(left, right, subject, test.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken);
        return equal === null ? null : !equal;
      }
      default:
        // The result of any other operator is not known, and the predicate is then not proven.
        return null;
    }
  }

  /** A proven predicate about the same subject answers what its type states. */
  private answerOfCall(call: ts.CallExpression, { parameter, member }: Subject): Truth {
    const signature = this.checker.getResolvedSignature(call);
    const predicate = signature && this.checker.getTypePredicateOfSignature(signature);
    if (predicate?.kind !== ts.TypePredicateKind.Identifier || signature?.declaration === undefined) return null;
    const argument = call.arguments[predicate.parameterIndex];
    if (argument === undefined || !this.isParameter(argument, parameter)) return null;
    return this.isProven(signature.declaration, predicate, member) ? this.checker.isTypeAssignableTo(member, predicate.type) : null;
  }

  private areEqual(left: ts.Expression, right: ts.Expression, subject: Subject, isLoose: boolean): Truth {
    const [a, b] = [this.typeOf(left, subject), this.typeOf(right, subject)];
    if (a === null || b === null) return null;
    const [p, q] = [absenceOf(a), absenceOf(b)];
    if (p !== null && q !== null) return isLoose || p === q;
    if (p !== null || q !== null) return isNeverAbsent(p === null ? a : b) ? false : null;
    const [x, y] = [literalValueOf(a, this.checker), literalValueOf(b, this.checker)];
    return x === undefined || y === undefined ? null : x === y;
  }

  /** The type of an operand: of the subject, of a property of it, or of another expression that does not read it. */
  private typeOf(node: ts.Expression, { parameter, member }: Subject): ts.Type | null {
    const operand = skipParens(node);
    if (this.isParameter(operand, parameter)) return member;
    if (ts.isPropertyAccessExpression(operand)) {
      if (!this.isParameter(operand.expression, parameter)) return null;
      const property = this.checker.getPropertyOfType(member, operand.name.text);
      return property === undefined ? null : this.checker.getTypeOfSymbolAtLocation(property, node);
    }
    return ts.isIdentifier(operand) || ts.isLiteralExpression(operand) || operand.kind === ts.SyntaxKind.NullKeyword ? this.checker.getTypeAtLocation(operand) : null;
  }

  private isParameter(node: ts.Expression, parameter: ts.Symbol): boolean {
    const name = skipParens(node);
    return ts.isIdentifier(name) && this.checker.getSymbolAtLocation(name) === parameter;
  }
}

/** The variable, the `this` or the call whose value or part the expression reads. */
function rootOf(at: ts.Node): ts.Node {
  let node = at;
  while (ts.isParenthesizedExpression(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    node = node.expression;
  }
  return node;
}

function hasBody(declaration: ts.SignatureDeclaration | ts.JSDocSignature): declaration is ts.SignatureDeclaration & Body {
  return ts.isFunctionLike(declaration) && "body" in declaration && declaration.body !== undefined;
}

function returnedBy({ body }: Body): ts.Expression | null {
  if (!ts.isBlock(body)) return ts.isExpression(body) ? body : null;
  const [only] = body.statements;
  return body.statements.length === 1 && only !== undefined && ts.isReturnStatement(only) ? (only.expression ?? null) : null;
}

/** Whether the function is `if (test) throw …;` with a test that `holds` accepts. */
function isThrowWhen({ body }: Body, holds: (test: ts.Expression) => boolean): boolean {
  if (!ts.isBlock(body) || body.statements.length !== 1) return false;
  const [only] = body.statements;
  if (only === undefined || !ts.isIfStatement(only) || only.elseStatement !== undefined) return false;
  const thrown = ts.isBlock(only.thenStatement) ? only.thenStatement.statements[0] : only.thenStatement;
  return thrown !== undefined && ts.isThrowStatement(thrown) && holds(only.expression);
}

/** The operand of a `!`. */
function negated(node: ts.Expression): ts.Expression | null {
  const test = skipParens(node);
  return ts.isPrefixUnaryExpression(test) && test.operator === ts.SyntaxKind.ExclamationToken ? test.operand : null;
}

function membersOf(type: ts.Type): readonly ts.Type[] {
  return type.isUnion() ? type.types : [type];
}

function absenceOf(type: ts.Type): "undefined" | "null" | null {
  if ((type.flags & ts.TypeFlags.Undefined) !== 0) return "undefined";
  return (type.flags & ts.TypeFlags.Null) !== 0 ? "null" : null;
}

const PRESENT = ts.TypeFlags.Object | ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.Undefined | ts.TypeFlags.Null;

/** An intersection is present where one of its parts is: a number type with a brand. */
function isNeverAbsent(type: ts.Type): boolean {
  if (type.isIntersection()) return type.types.some(isNeverAbsent);
  return membersOf(type).every((member) => member.isIntersection() ? isNeverAbsent(member) : (member.flags & PRESENT) !== 0 && absenceOf(member) === null);
}

/** An object is true and an absent value is false. */
function truthinessOf(type: ts.Type): Truth {
  if (absenceOf(type) !== null) return false;
  return (type.flags & ts.TypeFlags.Object) !== 0 ? true : null;
}
