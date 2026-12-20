import ts from "typescript";
import type {
  BindingCategory,
  BindingScalarValue,
  BindingStatus,
  BindingWidget,
  RepoFileEntry,
} from "../live-component-types";
import { analyzeCssAndProviderContexts } from "./css-context-analyzer";
import {
  STATIC_ANALYZER_VERSION,
  type AnalyzedProp,
  type AnalyzerDiagnostic,
  type CvaAxisInfo,
  type CvaRecipeInfo,
  type OperationCapabilities,
  type SelectedUsageTarget,
  type SourceEvidence,
  type StaticComponentAnalysis,
} from "./types";
import {
  createVirtualRepoWorkspace,
  fromVirtualPath,
  sanitizeRepoRelPath,
  toVirtualPath,
} from "./virtual-repo-fs";

function toTitleLabel(name: string): string {
  const spaced = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function getLineCol(sf: ts.SourceFile, pos: number): { line: number; column: number } {
  const lc = sf.getLineAndCharacterOfPosition(pos);
  return { line: lc.line + 1, column: lc.character + 1 };
}

function getPropertyKeyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name) && ts.isStringLiteral(name.expression)) {
    return name.expression.text;
  }
  return null;
}

function extractLiteralInitializerValue(expr: ts.Expression | undefined): BindingScalarValue | undefined {
  if (!expr) return undefined;
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  if (ts.isNumericLiteral(expr)) return Number(expr.text);
  if (
    ts.isPrefixUnaryExpression(expr) &&
    expr.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(expr.operand)
  ) {
    return -Number(expr.operand.text);
  }
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return false;
  return undefined;
}

function unwrapExpr(expr: ts.Expression): ts.Expression {
  let cur = expr;
  while (true) {
    if (ts.isParenthesizedExpression(cur)) cur = cur.expression;
    else if (ts.isAsExpression(cur)) cur = cur.expression;
    else if (ts.isSatisfiesExpression(cur)) cur = cur.expression;
    else if (ts.isTypeAssertionExpression(cur)) cur = cur.expression;
    else break;
  }
  return cur;
}

/**
 * Statically detects whether a component's render function unambiguously returns
 * only `null` or `undefined` (never mounts any DOM node).
 */
function componentReturnsNullOnly(decl: ts.Declaration | undefined): boolean {
  if (!decl) return false;
  let fn: ts.FunctionLikeDeclarationBase | undefined;
  if (ts.isFunctionDeclaration(decl) || ts.isFunctionExpression(decl) || ts.isArrowFunction(decl)) {
    fn = decl;
  } else if (ts.isVariableDeclaration(decl) && decl.initializer) {
    const init = unwrapExpr(decl.initializer);
    if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
      fn = init;
    } else if (ts.isCallExpression(init) && init.arguments[0]) {
      const arg = unwrapExpr(init.arguments[0]);
      if (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)) {
        fn = arg;
      }
    }
  }
  if (!fn || !fn.body) return false;

  const isNullishExpr = (e: ts.Expression | undefined): boolean => {
    if (!e) return true;
    const u = unwrapExpr(e);
    return (
      u.kind === ts.SyntaxKind.NullKeyword ||
      (ts.isIdentifier(u) && u.text === "undefined")
    );
  };

  if (!ts.isBlock(fn.body)) {
    return isNullishExpr(fn.body);
  }

  const returnExprs: Array<ts.Expression | undefined> = [];
  const visitBody = (node: ts.Node) => {
    // Do not descend into nested functions
    if (
      node !== fn!.body &&
      (ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node))
    ) {
      return;
    }
    if (ts.isReturnStatement(node)) {
      returnExprs.push(node.expression);
      return;
    }
    ts.forEachChild(node, visitBody);
  };
  visitBody(fn.body);

  return returnExprs.length > 0 && returnExprs.every(isNullishExpr);
}

function extractCvaRecipeFromInitializer(
  varName: string,
  initializer: ts.Expression,
  sf: ts.SourceFile,
  relPath: string,
): CvaRecipeInfo | null {
  const unwrapped = unwrapExpr(initializer);
  if (!ts.isCallExpression(unwrapped)) return null;
  const callee = unwrapped.expression;
  const calleeName = ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : "";
  if (calleeName !== "cva") return null;

  const configArg = unwrapped.arguments[1];
  if (!configArg) return null;
  const configObj = unwrapExpr(configArg);
  if (!ts.isObjectLiteralExpression(configObj)) return null;

  let variantsObj: ts.ObjectLiteralExpression | null = null;
  let defaultsObj: ts.ObjectLiteralExpression | null = null;

  for (const prop of configObj.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = getPropertyKeyName(prop.name);
    if (key === "variants") {
      const val = unwrapExpr(prop.initializer);
      if (ts.isObjectLiteralExpression(val)) variantsObj = val;
    } else if (key === "defaultVariants") {
      const val = unwrapExpr(prop.initializer);
      if (ts.isObjectLiteralExpression(val)) defaultsObj = val;
    }
  }
  if (!variantsObj) return null;

  const defaultMap = new Map<string, string>();
  if (defaultsObj) {
    for (const prop of defaultsObj.properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      const key = getPropertyKeyName(prop.name);
      const val = extractLiteralInitializerValue(unwrapExpr(prop.initializer));
      if (key && val !== undefined) defaultMap.set(key, String(val));
    }
  }

  const axes: CvaAxisInfo[] = [];
  for (const axisProp of variantsObj.properties) {
    if (!ts.isPropertyAssignment(axisProp)) continue;
    const axisName = getPropertyKeyName(axisProp.name);
    if (!axisName) continue;
    const choicesVal = unwrapExpr(axisProp.initializer);
    if (!ts.isObjectLiteralExpression(choicesVal)) continue;

    // Preserve declared choice order inside CVA recipe
    const options: string[] = [];
    for (const choiceProp of choicesVal.properties) {
      if (ts.isPropertyAssignment(choiceProp) || ts.isShorthandPropertyAssignment(choiceProp)) {
        const choiceName = getPropertyKeyName(choiceProp.name);
        if (choiceName !== null) options.push(choiceName);
      }
    }
    const lc = getLineCol(sf, axisProp.getStart(sf));
    axes.push({
      axisName,
      options,
      defaultOption: defaultMap.get(axisName),
      evidence: {
        filePath: relPath,
        line: lc.line,
        column: lc.column,
        symbolName: `${varName}.variants.${axisName}`,
        provenance: "cva-variant",
      },
    });
  }

  const startLc = getLineCol(sf, unwrapped.getStart(sf));
  return {
    variableName: varName,
    filePath: relPath,
    line: startLc.line,
    axes,
  };
}

function collectReferencedCvaRecipes(
  rootTypeNode: ts.TypeNode | undefined,
  checker: ts.TypeChecker,
  visitedTypes = new Set<ts.Node>(),
): CvaRecipeInfo[] {
  const recipes: CvaRecipeInfo[] = [];
  const seenRecipeKey = new Set<string>();

  const inspectRecipeSymbol = (sym: ts.Symbol | undefined) => {
    if (!sym) return;
    const resolved =
      sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
    for (const decl of resolved.getDeclarations() ?? []) {
      if (ts.isVariableDeclaration(decl) && decl.initializer && ts.isIdentifier(decl.name)) {
        const sf = decl.getSourceFile();
        const rel = fromVirtualPath(sf.fileName);
        if (!rel) continue;
        const key = `${rel}:${decl.name.text}`;
        if (seenRecipeKey.has(key)) continue;
        const recipe = extractCvaRecipeFromInitializer(decl.name.text, decl.initializer, sf, rel);
        if (recipe) {
          seenRecipeKey.add(key);
          recipes.push(recipe);
        }
      }
    }
  };

  const walkTypeNode = (node: ts.TypeNode | undefined) => {
    if (!node || visitedTypes.has(node)) return;
    visitedTypes.add(node);

    if (ts.isTypeReferenceNode(node)) {
      const refName = ts.isIdentifier(node.typeName)
        ? node.typeName.text
        : ts.isQualifiedName(node.typeName)
          ? node.typeName.right.text
          : "";
      if (refName === "VariantProps" && node.typeArguments?.length) {
        const arg = node.typeArguments[0];
        if (ts.isTypeQueryNode(arg)) {
          const sym = checker.getSymbolAtLocation(arg.exprName);
          inspectRecipeSymbol(sym);
        }
      } else {
        const sym = checker.getSymbolAtLocation(node.typeName);
        if (sym) {
          const resolved =
            sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
          for (const decl of resolved.getDeclarations() ?? []) {
            if (!fromVirtualPath(decl.getSourceFile().fileName)) continue;
            if (ts.isTypeAliasDeclaration(decl)) {
              walkTypeNode(decl.type);
            } else if (ts.isInterfaceDeclaration(decl) && decl.heritageClauses) {
              for (const clause of decl.heritageClauses) {
                for (const ht of clause.types) {
                  if (ts.isIdentifier(ht.expression)) {
                    const hSym = checker.getSymbolAtLocation(ht.expression);
                    if (hSym) {
                      const hResolved =
                        hSym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(hSym) : hSym;
                      for (const hDecl of hResolved.getDeclarations() ?? []) {
                        if (ts.isTypeAliasDeclaration(hDecl) && fromVirtualPath(hDecl.getSourceFile().fileName)) {
                          walkTypeNode(hDecl.type);
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
        if (node.typeArguments) {
          for (const ta of node.typeArguments) walkTypeNode(ta);
        }
      }
      return;
    }

    if (ts.isIntersectionTypeNode(node) || ts.isUnionTypeNode(node)) {
      for (const t of node.types) walkTypeNode(t);
    } else if (ts.isParenthesizedTypeNode(node)) {
      walkTypeNode(node.type);
    }
  };

  walkTypeNode(rootTypeNode);
  return recipes;
}

function findUnresolvedImportedTypeRefs(
  rootTypeNode: ts.TypeNode | undefined,
  sf: ts.SourceFile,
  missingBySpecifier: Map<string, { specifier: string; candidatePaths: string[] }>,
  checker: ts.TypeChecker,
): Array<{ typeName: string; specifier: string; candidatePaths: string[]; line: number; column: number }> {
  const importedFromSpec = new Map<string, string>();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const spec = stmt.moduleSpecifier.text;
    const ic = stmt.importClause;
    if (!ic) continue;
    if (ic.name) importedFromSpec.set(ic.name.text, spec);
    if (ic.namedBindings) {
      if (ts.isNamedImports(ic.namedBindings)) {
        for (const el of ic.namedBindings.elements) {
          importedFromSpec.set(el.name.text, spec);
        }
      } else if (ts.isNamespaceImport(ic.namedBindings)) {
        importedFromSpec.set(ic.namedBindings.name.text, spec);
      }
    }
  }

  const hits: Array<{ typeName: string; specifier: string; candidatePaths: string[]; line: number; column: number }> = [];
  const seen = new Set<string>();

  const walk = (node: ts.Node) => {
    if (ts.isTypeReferenceNode(node)) {
      const rootId = ts.isIdentifier(node.typeName)
        ? node.typeName.text
        : ts.isQualifiedName(node.typeName) && ts.isIdentifier(node.typeName.left)
          ? node.typeName.left.text
          : "";
      const spec = importedFromSpec.get(rootId);
      if (spec && missingBySpecifier.has(spec)) {
        const key = `${rootId}::${spec}`;
        if (!seen.has(key)) {
          seen.add(key);
          const lc = getLineCol(sf, node.getStart(sf));
          hits.push({
            typeName: node.typeName.getText(sf),
            specifier: spec,
            candidatePaths: missingBySpecifier.get(spec)!.candidatePaths,
            line: lc.line,
            column: lc.column,
          });
        }
      } else {
        const sym = checker.getSymbolAtLocation(node.typeName);
        for (const decl of sym?.getDeclarations() ?? []) {
          if (ts.isTypeAliasDeclaration(decl) && decl.getSourceFile() === sf) {
            walk(decl.type);
          }
        }
      }
    }
    ts.forEachChild(node, walk);
  };

  if (rootTypeNode) walk(rootTypeNode);
  return hits;
}

type ExtractedComponentSignature = {
  exportKind: StaticComponentAnalysis["exportKind"];
  propsTypeNode?: ts.TypeNode;
  propsType?: ts.Type;
  propsParamNode?: ts.ParameterDeclaration;
  destructuredNames: Set<string>;
  destructuredDefaults: Map<string, { value: BindingScalarValue; evidence: SourceEvidence }>;
  declFile: ts.SourceFile;
  declRelPath: string;
};

function extractDestructuredDefaults(
  param: ts.ParameterDeclaration | undefined,
  sf: ts.SourceFile,
  relPath: string,
): {
  names: Set<string>;
  defaults: Map<string, { value: BindingScalarValue; evidence: SourceEvidence }>;
} {
  const names = new Set<string>();
  const defaults = new Map<string, { value: BindingScalarValue; evidence: SourceEvidence }>();
  if (!param || !ts.isObjectBindingPattern(param.name)) return { names, defaults };

  for (const el of param.name.elements) {
    if (el.dotDotDotToken) continue;
    const propName = el.propertyName
      ? getPropertyKeyName(el.propertyName)
      : ts.isIdentifier(el.name)
        ? el.name.text
        : null;
    if (!propName) continue;
    names.add(propName);
    if (el.initializer) {
      const lit = extractLiteralInitializerValue(unwrapExpr(el.initializer));
      if (lit !== undefined) {
        const lc = getLineCol(sf, el.getStart(sf));
        defaults.set(propName, {
          value: lit,
          evidence: {
            filePath: relPath,
            line: lc.line,
            column: lc.column,
            symbolName: propName,
            provenance: "destructured-default",
          },
        });
      }
    }
  }
  return { names, defaults };
}

function isCallNamed(expr: ts.CallExpression, names: readonly string[]): boolean {
  const callee = expr.expression;
  if (ts.isIdentifier(callee)) return names.includes(callee.text);
  if (ts.isPropertyAccessExpression(callee)) return names.includes(callee.name.text);
  return false;
}

function extractForwardRefSignature(
  call: ts.CallExpression,
  sf: ts.SourceFile,
  relPath: string,
  checker: ts.TypeChecker,
  exportKind: "forwardRef" | "memo",
): ExtractedComponentSignature {
  const renderArg = call.arguments[0] ? unwrapExpr(call.arguments[0]) : undefined;
  let param: ts.ParameterDeclaration | undefined;
  if (renderArg && (ts.isArrowFunction(renderArg) || ts.isFunctionExpression(renderArg))) {
    param = renderArg.parameters[0];
  }
  const { names, defaults } = extractDestructuredDefaults(param, sf, relPath);

  const typeArgProps = call.typeArguments?.[1];
  const propsTypeNode = typeArgProps ?? param?.type;
  const propsType = propsTypeNode
    ? checker.getTypeFromTypeNode(propsTypeNode)
    : param
      ? checker.getTypeAtLocation(param)
      : undefined;

  return {
    exportKind,
    propsTypeNode,
    propsType,
    propsParamNode: param,
    destructuredNames: names,
    destructuredDefaults: defaults,
    declFile: sf,
    declRelPath: relPath,
  };
}

function extractComponentSignatureFromDecl(
  decl: ts.Declaration,
  checker: ts.TypeChecker,
): ExtractedComponentSignature | null {
  const sf = decl.getSourceFile();
  const relPath = fromVirtualPath(sf.fileName) ?? "";

  if (ts.isFunctionDeclaration(decl) || ts.isFunctionExpression(decl) || ts.isArrowFunction(decl)) {
    const param = decl.parameters[0];
    const { names, defaults } = extractDestructuredDefaults(param, sf, relPath);
    const propsType = param ? checker.getTypeAtLocation(param) : undefined;
    return {
      exportKind: ts.isArrowFunction(decl) ? "arrow" : "function",
      propsTypeNode: param?.type,
      propsType,
      propsParamNode: param,
      destructuredNames: names,
      destructuredDefaults: defaults,
      declFile: sf,
      declRelPath: relPath,
    };
  }

  if (ts.isVariableDeclaration(decl)) {
    const init = decl.initializer ? unwrapExpr(decl.initializer) : undefined;
    if (init && ts.isCallExpression(init) && isCallNamed(init, ["memo"])) {
      const inner = init.arguments[0] ? unwrapExpr(init.arguments[0]) : undefined;
      if (inner && (ts.isFunctionExpression(inner) || ts.isArrowFunction(inner))) {
        const sig = extractComponentSignatureFromDecl(inner, checker);
        return sig ? { ...sig, exportKind: "memo" } : null;
      }
      if (inner && ts.isCallExpression(inner) && isCallNamed(inner, ["forwardRef"])) {
        return extractForwardRefSignature(inner, sf, relPath, checker, "memo");
      }
      if (inner && ts.isIdentifier(inner)) {
        const sym = checker.getSymbolAtLocation(inner);
        const target = sym?.valueDeclaration ?? sym?.getDeclarations()?.[0];
        if (target) {
          const sig = extractComponentSignatureFromDecl(target, checker);
          return sig ? { ...sig, exportKind: "memo" } : null;
        }
      }
    }

    if (init && ts.isCallExpression(init) && isCallNamed(init, ["forwardRef"])) {
      return extractForwardRefSignature(init, sf, relPath, checker, "forwardRef");
    }

    if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
      const param = init.parameters[0];
      const { names, defaults } = extractDestructuredDefaults(param, sf, relPath);
      let propsTypeNode = param?.type;
      let propsType = param ? checker.getTypeAtLocation(param) : undefined;
      if (!propsTypeNode && decl.type && ts.isTypeReferenceNode(decl.type) && decl.type.typeArguments?.length) {
        propsTypeNode = decl.type.typeArguments[0];
        propsType = checker.getTypeFromTypeNode(propsTypeNode);
      }
      return {
        exportKind: ts.isArrowFunction(init) ? "arrow" : "function",
        propsTypeNode,
        propsType,
        propsParamNode: param,
        destructuredNames: names,
        destructuredDefaults: defaults,
        declFile: sf,
        declRelPath: relPath,
      };
    }

    if (init && ts.isIdentifier(init)) {
      const sym = checker.getSymbolAtLocation(init);
      const target = sym?.valueDeclaration ?? sym?.getDeclarations()?.[0];
      if (target && target !== decl) {
        return extractComponentSignatureFromDecl(target, checker);
      }
    }
  }

  return null;
}

function isErrorOrAnyType(t: ts.Type): boolean {
  const flags = t.getFlags();
  if (flags & ts.TypeFlags.Any) return true;
  if ((t as unknown as { intrinsicName?: string }).intrinsicName === "error") return true;
  return false;
}

function classifyPropType(input: {
  name: string;
  type: ts.Type;
  checker: ts.TypeChecker;
  cvaAxis?: CvaAxisInfo;
  declaredDefault?: BindingScalarValue;
  unresolvedImportReason?: string;
}): {
  category: BindingCategory;
  status: BindingStatus;
  widget: BindingWidget;
  nativeUnit: string;
  min?: number;
  max?: number;
  step?: number;
  options?: string[];
  defaultValue?: BindingScalarValue;
  hasExplicitDefault: boolean;
  typeText: string;
  reason?: string;
} {
  const { name, type, checker, cvaAxis, declaredDefault, unresolvedImportReason } = input;
  const typeText = checker.typeToString(type);

  if (unresolvedImportReason) {
    return {
      category: "props",
      status: "unresolved",
      widget: "text",
      nativeUnit: "unresolved",
      hasExplicitDefault: false,
      typeText,
      reason: unresolvedImportReason,
    };
  }

  if (name === "children" || name === "icon" || name === "iconRight" || name === "spinner") {
    return {
      category: "slots",
      status: "requires-code",
      widget: "text",
      nativeUnit: "slot",
      hasExplicitDefault: false,
      typeText,
      reason: `ReactNode slot "${name}" requires JSX/code composition.`,
    };
  }
  if (name === "className" || name === "style" || name === "ref" || /^on[A-Z]/.test(name)) {
    return {
      category: /^on[A-Z]/.test(name) ? "behavior" : "props",
      status: "requires-code",
      widget: "text",
      nativeUnit: "code",
      hasExplicitDefault: false,
      typeText,
      reason: `Prop "${name}" (${typeText}) requires source-level or specialized editing.`,
    };
  }

  // CVA axis takes authoritative finite options & declared defaultVariants ONLY (never invent defaults)
  if (cvaAxis && cvaAxis.options.length > 0) {
    const isBooleanAxis =
      cvaAxis.options.length === 2 &&
      cvaAxis.options.includes("true") &&
      cvaAxis.options.includes("false");
    if (isBooleanAxis) {
      const hasDef = declaredDefault !== undefined || cvaAxis.defaultOption !== undefined;
      const def =
        declaredDefault !== undefined
          ? Boolean(declaredDefault)
          : cvaAxis.defaultOption !== undefined
            ? cvaAxis.defaultOption === "true"
            : undefined;
      return {
        category: "props",
        status: "editable",
        widget: "toggle",
        nativeUnit: "boolean",
        ...(def !== undefined ? { defaultValue: def } : {}),
        hasExplicitDefault: hasDef,
        typeText,
      };
    }
    const hasDef = declaredDefault !== undefined || cvaAxis.defaultOption !== undefined;
    const def =
      declaredDefault !== undefined
        ? String(declaredDefault)
        : cvaAxis.defaultOption;
    return {
      category: "props",
      status: "editable",
      widget: "select",
      nativeUnit: "enum",
      options: [...cvaAxis.options],
      ...(def !== undefined ? { defaultValue: def } : {}),
      hasExplicitDefault: hasDef,
      typeText,
    };
  }

  const nonNullable = checker.getNonNullableType(type);

  if (isErrorOrAnyType(nonNullable)) {
    return {
      category: "props",
      status: "unresolved",
      widget: "text",
      nativeUnit: "unresolved",
      hasExplicitDefault: false,
      typeText,
      reason: `Prop "${name}" resolved to unresolved or any type (${typeText}).`,
    };
  }

  if (nonNullable.getCallSignatures().length > 0) {
    return {
      category: "behavior",
      status: "requires-code",
      widget: "text",
      nativeUnit: "function",
      hasExplicitDefault: false,
      typeText,
      reason: `Callback prop "${name}" cannot be edited as a scalar control.`,
    };
  }

  const flags = nonNullable.getFlags();
  if (flags & ts.TypeFlags.Boolean || flags & ts.TypeFlags.BooleanLiteral) {
    return {
      category: name === "disabled" || name === "loading" ? "states" : "props",
      status: "editable",
      widget: "toggle",
      nativeUnit: "boolean",
      ...(typeof declaredDefault === "boolean" ? { defaultValue: declaredDefault } : {}),
      hasExplicitDefault: typeof declaredDefault === "boolean",
      typeText,
    };
  }

  if (nonNullable.isUnion()) {
    const members = nonNullable.types.filter(
      (m) => !(m.getFlags() & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)),
    );
    const allBoolean =
      members.length > 0 && members.every((m) => m.getFlags() & ts.TypeFlags.BooleanLiteral);
    if (allBoolean) {
      return {
        category: name === "disabled" || name === "loading" ? "states" : "props",
        status: "editable",
        widget: "toggle",
        nativeUnit: "boolean",
        ...(typeof declaredDefault === "boolean" ? { defaultValue: declaredDefault } : {}),
        hasExplicitDefault: typeof declaredDefault === "boolean",
        typeText,
      };
    }

    const stringLits: string[] = [];
    const numLits: number[] = [];
    let hasOther = false;
    let hasReactNode = false;
    for (const m of members) {
      if (m.isStringLiteral()) {
        stringLits.push(m.value);
      } else if (m.isNumberLiteral()) {
        numLits.push(m.value);
      } else {
        const s = checker.typeToString(m);
        if (s.includes("ReactElement") || s.includes("ReactNode") || s.includes("Iterable")) {
          hasReactNode = true;
        }
        hasOther = true;
      }
    }

    if (hasReactNode) {
      return {
        category: "slots",
        status: "requires-code",
        widget: "text",
        nativeUnit: "slot",
        hasExplicitDefault: false,
        typeText,
        reason: `Prop "${name}" accepts ReactNode/JSX elements and requires code editing.`,
      };
    }

    // String literal union: preserve declared option order AND leave defaultValue unset if undeclared!
    if (!hasOther && stringLits.length > 0 && numLits.length === 0) {
      const unique = [...new Set(stringLits)];
      return {
        category: name === "dir" ? "behavior" : "props",
        status: "editable",
        widget: "select",
        nativeUnit: "enum",
        options: unique,
        ...(typeof declaredDefault === "string" ? { defaultValue: declaredDefault } : {}),
        hasExplicitDefault: typeof declaredDefault === "string",
        typeText,
      };
    }

    // Numeric literal union: NEVER coerce numbers to strings via `widget: "select"`.
    // Use `widget: "number"` with min/max/step=1 for contiguous integer unions so
    // `validateBindingValues` & `computePreviewOverrides` preserve exact numeric types;
    // mark non-contiguous numeric unions as `requires-code` explicitly!
    if (!hasOther && numLits.length > 0 && stringLits.length === 0) {
      const uniqueNums = [...new Set(numLits)];
      const sortedNums = [...uniqueNums].sort((a, b) => a - b);
      const allIntegers = sortedNums.every((n) => Number.isInteger(n));
      const isContiguous =
        allIntegers &&
        sortedNums.every((n, idx) => idx === 0 || n === sortedNums[idx - 1] + 1);

      if (isContiguous) {
        return {
          category: "props",
          status: "editable",
          widget: "number",
          nativeUnit: "number",
          min: sortedNums[0],
          max: sortedNums[sortedNums.length - 1],
          step: 1,
          options: uniqueNums.map(String),
          ...(typeof declaredDefault === "number" ? { defaultValue: declaredDefault } : {}),
          hasExplicitDefault: typeof declaredDefault === "number",
          typeText,
        };
      }
      return {
        category: "props",
        status: "requires-code",
        widget: "number",
        nativeUnit: "number",
        options: uniqueNums.map(String),
        ...(typeof declaredDefault === "number" ? { defaultValue: declaredDefault } : {}),
        hasExplicitDefault: typeof declaredDefault === "number",
        typeText,
        reason: `Non-contiguous numeric union (${typeText}) cannot be safely validated without string coercion in current select controls.`,
      };
    }
  }

  if (nonNullable.isStringLiteral()) {
    return {
      category: "props",
      status: "editable",
      widget: "select",
      nativeUnit: "enum",
      options: [nonNullable.value],
      ...(typeof declaredDefault === "string" ? { defaultValue: declaredDefault } : {}),
      hasExplicitDefault: typeof declaredDefault === "string",
      typeText,
    };
  }

  if (flags & ts.TypeFlags.String) {
    return {
      category: "props",
      status: "editable",
      widget: "text",
      nativeUnit: "string",
      ...(typeof declaredDefault === "string" ? { defaultValue: declaredDefault } : {}),
      hasExplicitDefault: typeof declaredDefault === "string",
      typeText,
    };
  }

  if (flags & ts.TypeFlags.Number || nonNullable.isNumberLiteral()) {
    return {
      category: "props",
      status: "editable",
      widget: "number",
      nativeUnit: "number",
      ...(typeof declaredDefault === "number" ? { defaultValue: declaredDefault } : {}),
      hasExplicitDefault: typeof declaredDefault === "number",
      typeText,
    };
  }

  return {
    category: "props",
    status: "requires-code",
    widget: "text",
    nativeUnit: "code",
    hasExplicitDefault: false,
    typeText,
    reason: `Complex prop type "${typeText}" requires code editing.`,
  };
}

function buildPropCapabilities(input: {
  status: BindingStatus;
  hasMissingCssModule: boolean;
  returnsNullOnly: boolean;
  hasTrackedUsage: boolean;
}): OperationCapabilities {
  const { status, hasMissingCssModule, returnsNullOnly, hasTrackedUsage } = input;
  const editable = status === "editable";
  const previewable = editable && !hasMissingCssModule && !returnsNullOnly;
  const patchable = editable && hasTrackedUsage;

  return {
    staticAnalyzed: true,
    previewable,
    patchable,
    // Static discovery NEVER promises independent verification without a mounted fixture + measurement!
    independentlyVerifiable: false,
    previewableScopes: previewable ? ["this-use"] : [],
    patchableScopes: patchable ? ["this-use"] : [],
    verifiableScopes: [],
    reasons: {
      ...(returnsNullOnly
        ? { preview: "Selected export statically returns null/undefined and mounts no visible UI." }
        : hasMissingCssModule
          ? { preview: "A CSS Module is missing from the tracked files." }
          : !editable
            ? { preview: `Binding status "${status}" is not scalar-editable in preview.` }
            : {}),
      ...(!editable
        ? { patch: `Binding status "${status}" requires source code edits.` }
        : !hasTrackedUsage
          ? { patch: "Static analysis has no matched tracked usage site; a generated example cannot authorize a this-use patch." }
          : {}),
      verify:
        "Static prop discovery alone cannot prove independent verification; requires a mounted fixture, matched usage, and verified runtime measurement.",
    },
  };
}

/**
 * Analyzes a single selected component export using the installed TypeScript
 * compiler API over a strictly repository-confined, read-only virtual file set.
 * Never executes repository code, plugins, or arbitrary build config.
 */
export function analyzeComponentStatic(input: {
  repoKey: string;
  commitSha: string;
  packageRoot?: string;
  files: readonly RepoFileEntry[];
  modulePath: string;
  exportName: string;
  selectedUsage?: SelectedUsageTarget;
}): StaticComponentAnalysis {
  const packageRoot = sanitizeRepoRelPath(input.packageRoot ?? "") ?? "";
  const safeModulePath = sanitizeRepoRelPath(input.modulePath);
  const diagnostics: AnalyzerDiagnostic[] = [];

  const hasTrackedUsage = Boolean(
    input.selectedUsage &&
      !input.selectedUsage.exampleId.startsWith("generated:") &&
      sanitizeRepoRelPath(input.selectedUsage.filePath),
  );

  const workspace = createVirtualRepoWorkspace({
    files: input.files,
    packageRoot,
  });

  for (const rejected of workspace.rejectedPaths) {
    diagnostics.push({
      code: "PATH_OUTSIDE_REPO",
      severity: "error",
      message: `Rejected path outside repository root: "${rejected}".`,
    });
  }

  if (!safeModulePath || !workspace.filesByRelPath.has(safeModulePath)) {
    diagnostics.push({
      code: "MODULE_NOT_FOUND",
      severity: "error",
      message: `Component module "${input.modulePath}" is missing from the virtual file set.`,
      filePath: input.modulePath,
    });
    return {
      analyzerVersion: STATIC_ANALYZER_VERSION,
      repoKey: input.repoKey,
      commitSha: input.commitSha,
      packageRoot,
      modulePath: input.modulePath,
      exportName: input.exportName,
      exportKind: "unknown",
      props: [],
      cvaRecipes: [],
      contexts: [],
      styleImports: [],
      missingFiles: workspace.missingFiles,
      diagnostics,
      capabilities: {
        staticAnalyzed: false,
        previewable: false,
        patchable: false,
        independentlyVerifiable: false,
        previewableScopes: [],
        patchableScopes: [],
        verifiableScopes: [],
        reasons: {
          preview: "Target module missing from virtual file set.",
          patch: "Target module missing from virtual file set.",
          verify: "Target module missing from virtual file set.",
        },
      },
    };
  }

  const entryVirtualPath = toVirtualPath(safeModulePath);
  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    allowJs: true,
    checkJs: false,
    strict: false,
    strictNullChecks: true,
    noEmit: true,
    skipLibCheck: true,
    isolatedModules: true,
    allowSyntheticDefaultImports: true,
    esModuleInterop: true,
  };

  const host = workspace.createCompilerHost();
  const program = ts.createProgram([entryVirtualPath], compilerOptions, host);
  const checker = program.getTypeChecker();
  const targetSf = program.getSourceFile(entryVirtualPath);

  if (!targetSf) {
    diagnostics.push({
      code: "MODULE_NOT_FOUND",
      severity: "error",
      message: `TypeScript could not load virtual source file "${safeModulePath}".`,
      filePath: safeModulePath,
    });
    return {
      analyzerVersion: STATIC_ANALYZER_VERSION,
      repoKey: input.repoKey,
      commitSha: input.commitSha,
      packageRoot,
      modulePath: safeModulePath,
      exportName: input.exportName,
      exportKind: "unknown",
      props: [],
      cvaRecipes: [],
      contexts: [],
      styleImports: [],
      missingFiles: workspace.missingFiles,
      diagnostics,
      capabilities: {
        staticAnalyzed: false,
        previewable: false,
        patchable: false,
        independentlyVerifiable: false,
        previewableScopes: [],
        patchableScopes: [],
        verifiableScopes: [],
        reasons: {
          preview: "Source file could not be loaded by TypeScript.",
          patch: "Source file could not be loaded by TypeScript.",
          verify: "Source file could not be loaded by TypeScript.",
        },
      },
    };
  }

  // Resolve the exact selected export symbol FIRST so provider analysis is scoped ONLY to this export!
  const moduleSymbol = checker.getSymbolAtLocation(targetSf);
  const exportsList = moduleSymbol ? checker.getExportsOfModule(moduleSymbol) : [];
  let selectedExportSym = exportsList.find((s) => s.getName() === input.exportName);

  if (!selectedExportSym) {
    const defSym = exportsList.find((s) => s.getName() === "default");
    if (defSym) {
      const aliased = defSym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(defSym) : defSym;
      const decl = aliased.valueDeclaration ?? aliased.getDeclarations()?.[0];
      if (
        decl &&
        (ts.isFunctionDeclaration(decl) || ts.isClassDeclaration(decl)) &&
        decl.name?.text === input.exportName
      ) {
        selectedExportSym = defSym;
      }
    }
  }

  const resolvedExportSym = selectedExportSym
    ? selectedExportSym.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(selectedExportSym)
      : selectedExportSym
    : undefined;

  const targetDecl =
    resolvedExportSym?.valueDeclaration ?? resolvedExportSym?.getDeclarations()?.[0];

  const importedModulePaths: string[] = [];
  for (const sf of program.getSourceFiles()) {
    const rel = fromVirtualPath(sf.fileName);
    if (rel && rel !== safeModulePath) importedModulePaths.push(rel);
  }
  importedModulePaths.sort();

  const { contexts, styleImports, missingStylesheets } = analyzeCssAndProviderContexts({
    files: input.files,
    targetModulePath: safeModulePath,
    targetSourceFile: targetSf,
    resolveStyle: (specifier, fromFile) => workspace.resolveModuleSpecifier(specifier, fromFile).resolvedRelPath,
    selectedExportDecl: targetDecl,
    importedModulePaths,
  });

  const hasMissingCssModule = styleImports.some((s) => s.kind === "css-module" && !s.supportedByCurrentPreviewRenderer);
  if (hasMissingCssModule) {
    diagnostics.push({
      code: "CSS_MODULE_PREVIEW_UNSUPPORTED",
      severity: "warning",
      message:
        "An imported CSS Module could not be resolved from the tracked source files.",
      filePath: safeModulePath,
      relatedFiles: styleImports
        .filter((s) => s.kind === "css-module" && !s.supportedByCurrentPreviewRenderer)
        .map((s) => s.resolvedPath ?? s.specifier),
    });
  }

  for (const ms of missingStylesheets) {
    diagnostics.push({
      code: "GENERATED_STYLESHEET_ABSENT",
      severity: "info",
      message: `Stylesheet "${ms.fromFile}" imports "${ms.specifier}" (${ms.expectedPath}), which is absent from the Git-tracked virtual file set.`,
      filePath: ms.fromFile,
      line: ms.line,
      relatedFiles: [ms.expectedPath],
    });
  }

  for (const ctx of contexts) {
    if (ctx.apply.mechanism === "provider" && ctx.apply.confidence === "uncertain") {
      diagnostics.push({
        code: "UNCERTAIN_PROVIDER_CANDIDATE",
        severity: "info",
        message: `Uncertain provider candidate "${ctx.apply.providerName}" inferred from hook "${ctx.apply.hookName ?? ""}" without a matching exported Provider definition in the supplied files.`,
        filePath: ctx.evidence[0]?.filePath,
        line: ctx.evidence[0]?.line,
      });
    }
  }

  if (!selectedExportSym) {
    diagnostics.push({
      code: "EXPORT_NOT_FOUND",
      severity: "error",
      message: `Export "${input.exportName}" was not found in "${safeModulePath}". Available exports: ${exportsList.map((e) => e.getName()).sort().join(", ") || "(none)"}.`,
      filePath: safeModulePath,
    });
    return {
      analyzerVersion: STATIC_ANALYZER_VERSION,
      repoKey: input.repoKey,
      commitSha: input.commitSha,
      packageRoot,
      modulePath: safeModulePath,
      exportName: input.exportName,
      exportKind: "unknown",
      props: [],
      cvaRecipes: [],
      contexts,
      styleImports,
      missingFiles: workspace.missingFiles,
      diagnostics,
      capabilities: {
        staticAnalyzed: false,
        previewable: false,
        patchable: false,
        independentlyVerifiable: false,
        previewableScopes: [],
        patchableScopes: [],
        verifiableScopes: [],
        reasons: {
          preview: `Export "${input.exportName}" not found.`,
          patch: `Export "${input.exportName}" not found.`,
          verify: `Export "${input.exportName}" not found.`,
        },
      },
    };
  }

  const sig = targetDecl ? extractComponentSignatureFromDecl(targetDecl, checker) : null;
  if (!sig) {
    diagnostics.push({
      code: "AMBIGUOUS_PROPS_TYPE",
      severity: "warning",
      message: `Export "${input.exportName}" in "${safeModulePath}" is not a statically analyzable React function/forwardRef/memo component.`,
      filePath: safeModulePath,
    });
    return {
      analyzerVersion: STATIC_ANALYZER_VERSION,
      repoKey: input.repoKey,
      commitSha: input.commitSha,
      packageRoot,
      modulePath: safeModulePath,
      exportName: input.exportName,
      exportKind: "unknown",
      props: [],
      cvaRecipes: [],
      contexts,
      styleImports,
      missingFiles: workspace.missingFiles,
      diagnostics,
      capabilities: {
        staticAnalyzed: true,
        previewable: false,
        patchable: false,
        independentlyVerifiable: false,
        previewableScopes: [],
        patchableScopes: [],
        verifiableScopes: [],
        reasons: {
          preview: "Component signature could not be analyzed statically.",
          patch: "Component signature could not be analyzed statically.",
          verify: "Component signature could not be analyzed statically.",
        },
      },
    };
  }

  const returnsNullOnly = componentReturnsNullOnly(targetDecl);
  if (returnsNullOnly) {
    diagnostics.push({
      code: "NULL_OR_UNMOUNTED_RENDER",
      severity: "warning",
      message: `Export "${input.exportName}" statically returns null/undefined and mounts no visible DOM element.`,
      filePath: sig.declRelPath,
    });
  }

  // Canonicalize missing files
  workspace.missingFiles.sort(
    (a, b) => a.fromFile.localeCompare(b.fromFile) || a.specifier.localeCompare(b.specifier),
  );
  const missingBySpecifier = new Map<string, { specifier: string; candidatePaths: string[] }>();
  for (const mf of workspace.missingFiles) {
    missingBySpecifier.set(mf.specifier, {
      specifier: mf.specifier,
      candidatePaths: mf.candidatePaths,
    });
    diagnostics.push({
      code: "MISSING_SOURCE_FILE",
      severity: "warning",
      message: mf.reason,
      filePath: mf.fromFile,
      relatedFiles: mf.candidatePaths,
    });
  }

  const unresolvedRefs = findUnresolvedImportedTypeRefs(
    sig.propsTypeNode,
    sig.declFile,
    missingBySpecifier,
    checker,
  );
  for (const ur of unresolvedRefs) {
    diagnostics.push({
      code: "UNRESOLVED_IMPORTED_TYPE",
      severity: "error",
      message: `Public props of "${input.exportName}" reference imported type "${ur.typeName}" from "${ur.specifier}", which was not provided in the virtual file set.`,
      filePath: sig.declRelPath,
      line: ur.line,
      column: ur.column,
      relatedFiles: ur.candidatePaths,
    });
  }

  const cvaRecipes = collectReferencedCvaRecipes(sig.propsTypeNode, checker);
  const cvaAxisByName = new Map<string, CvaAxisInfo>();
  for (const recipe of cvaRecipes) {
    for (const axis of recipe.axes) {
      cvaAxisByName.set(axis.axisName, axis);
    }
  }

  const props: AnalyzedProp[] = [];
  const emittedPropNames = new Set<string>();

  if (sig.propsType && !isErrorOrAnyType(sig.propsType)) {
    const propSymbols = sig.propsType.getProperties();
    for (const propSym of propSymbols) {
      const propName = propSym.getName();
      if (emittedPropNames.has(propName)) continue;

      const cvaAxis = cvaAxisByName.get(propName);
      const decls = propSym.getDeclarations() ?? [];
      const repoDecl = decls.find((d) => fromVirtualPath(d.getSourceFile().fileName) !== null);
      const isFromRepo = Boolean(repoDecl);
      const isDestructured = sig.destructuredNames.has(propName);
      const isCva = Boolean(cvaAxis);

      if (!isFromRepo && !isCva && !isDestructured) {
        continue;
      }

      const propType = checker.getTypeOfSymbolAtLocation(
        propSym,
        repoDecl ?? sig.propsParamNode ?? targetDecl!,
      );
      const defaultRec = sig.destructuredDefaults.get(propName);

      let propUnresolvedReason: string | undefined;
      if (repoDecl && (ts.isPropertySignature(repoDecl) || ts.isPropertyDeclaration(repoDecl)) && repoDecl.type) {
        const propMissing = findUnresolvedImportedTypeRefs(
          repoDecl.type,
          repoDecl.getSourceFile(),
          missingBySpecifier,
          checker,
        );
        if (propMissing.length > 0) {
          const first = propMissing[0];
          propUnresolvedReason = `UNRESOLVED_IMPORTED_TYPE: "${first.typeName}" imported from missing file "${first.specifier}"`;
          diagnostics.push({
            code: "UNRESOLVED_IMPORTED_TYPE",
            severity: "error",
            message: `Prop "${propName}" on "${input.exportName}" references unresolved imported type "${first.typeName}" from "${first.specifier}".`,
            filePath: fromVirtualPath(repoDecl.getSourceFile().fileName) ?? sig.declRelPath,
            line: first.line,
            column: first.column,
            relatedFiles: first.candidatePaths,
          });
        }
      }

      const classified = classifyPropType({
        name: propName,
        type: propType,
        checker,
        cvaAxis,
        declaredDefault: defaultRec?.value,
        unresolvedImportReason: propUnresolvedReason,
      });

      const evidenceNode = repoDecl ?? sig.propsParamNode ?? targetDecl!;
      const evSf = evidenceNode.getSourceFile();
      const evRel = fromVirtualPath(evSf.fileName) ?? sig.declRelPath;
      const lc = getLineCol(evSf, evidenceNode.getStart(evSf));

      const evidence: SourceEvidence = cvaAxis
        ? cvaAxis.evidence
        : {
            filePath: evRel,
            line: lc.line,
            column: lc.column,
            symbolName: propName,
            provenance:
              sig.exportKind === "forwardRef"
                ? "forward-ref"
                : evRel !== sig.declRelPath
                  ? "imported-type"
                  : "ts-prop",
          };

      emittedPropNames.add(propName);
      props.push({
        id: classified.category === "slots" ? `slot:${propName}` : `prop:${propName}`,
        name: propName,
        label: toTitleLabel(propName),
        category: classified.category,
        status: classified.status,
        widget: classified.widget,
        nativeUnit: classified.nativeUnit,
        ...(classified.min !== undefined ? { min: classified.min } : {}),
        ...(classified.max !== undefined ? { max: classified.max } : {}),
        ...(classified.step !== undefined ? { step: classified.step } : {}),
        ...(classified.options ? { options: classified.options } : {}),
        ...(classified.defaultValue !== undefined ? { defaultValue: classified.defaultValue } : {}),
        hasExplicitDefault: classified.hasExplicitDefault,
        typeText: classified.typeText,
        optional: Boolean(propSym.flags & ts.SymbolFlags.Optional) || defaultRec !== undefined,
        ...(classified.reason ? { reason: classified.reason } : {}),
        evidence,
        capabilities: buildPropCapabilities({
          status: classified.status,
          hasMissingCssModule,
          returnsNullOnly,
          hasTrackedUsage,
        }),
      });
    }
  } else if (unresolvedRefs.length > 0) {
    // Whole props type is unresolved due to missing imported file; diagnostic already recorded.
  } else if (sig.propsParamNode && !sig.propsTypeNode) {
    diagnostics.push({
      code: "AMBIGUOUS_PROPS_TYPE",
      severity: "info",
      message: `Export "${input.exportName}" has no TypeScript props annotation; destructured parameters are marked unresolved or slot-only.`,
      filePath: sig.declRelPath,
    });
    for (const dName of [...sig.destructuredNames].sort()) {
      if (emittedPropNames.has(dName)) continue;
      emittedPropNames.add(dName);
      const isSlot = dName === "children";
      const lc = getLineCol(sig.declFile, sig.propsParamNode.getStart(sig.declFile));
      const status: BindingStatus = isSlot ? "requires-code" : "unresolved";
      props.push({
        id: isSlot ? `slot:${dName}` : `prop:${dName}`,
        name: dName,
        label: toTitleLabel(dName),
        category: isSlot ? "slots" : "props",
        status,
        widget: "text",
        nativeUnit: isSlot ? "slot" : "unresolved",
        hasExplicitDefault: false,
        typeText: "unknown",
        optional: true,
        reason: isSlot
          ? 'ReactNode slot "children" requires JSX/code composition.'
          : `Untyped parameter "${dName}" has no TypeScript type annotation.`,
        evidence: {
          filePath: sig.declRelPath,
          line: lc.line,
          column: lc.column,
          symbolName: dName,
          provenance: "ts-prop",
        },
        capabilities: buildPropCapabilities({
          status,
          hasMissingCssModule,
          returnsNullOnly,
          hasTrackedUsage,
        }),
      });
    }
  }

  for (const [axisName, axis] of cvaAxisByName.entries()) {
    if (emittedPropNames.has(axisName)) continue;
    const defaultRec = sig.destructuredDefaults.get(axisName);
    const classified = classifyPropType({
      name: axisName,
      type: checker.getStringType(),
      checker,
      cvaAxis: axis,
      declaredDefault: defaultRec?.value,
    });
    emittedPropNames.add(axisName);
    props.push({
      id: `prop:${axisName}`,
      name: axisName,
      label: toTitleLabel(axisName),
      category: classified.category,
      status: classified.status,
      widget: classified.widget,
      nativeUnit: classified.nativeUnit,
      ...(classified.options ? { options: classified.options } : {}),
      ...(classified.defaultValue !== undefined ? { defaultValue: classified.defaultValue } : {}),
      hasExplicitDefault: classified.hasExplicitDefault,
      typeText: axis.options.map((o) => JSON.stringify(o)).join(" | "),
      optional: true,
      evidence: axis.evidence,
      capabilities: buildPropCapabilities({
        status: classified.status,
        hasMissingCssModule,
        returnsNullOnly,
        hasTrackedUsage,
      }),
    });
  }

  const hasProviderContext = contexts.some((c) => c.mechanism === "provider");
  const hasEditableProp = props.some((p) => p.status === "editable");
  const hasUnresolvedWholeProps = unresolvedRefs.length > 0;

  if (hasProviderContext) {
    diagnostics.push({
      code: "IMPERATIVE_OR_PROVIDER_FIXTURE_NEEDED",
      severity: "info",
      message:
        "Selected export consumes a React Context provider. Mounting it faithfully may require wrapping it in its provider or fixture.",
      filePath: safeModulePath,
    });
  }

  // Deterministic ordering of diagnostics
  diagnostics.sort(
    (a, b) =>
      a.code.localeCompare(b.code) ||
      (a.filePath ?? "").localeCompare(b.filePath ?? "") ||
      (a.line ?? 0) - (b.line ?? 0) ||
      a.message.localeCompare(b.message),
  );

  const previewable = !hasMissingCssModule && !hasUnresolvedWholeProps && !returnsNullOnly;
  const patchable = hasEditableProp && !hasUnresolvedWholeProps && hasTrackedUsage;

  const componentCapabilities: OperationCapabilities = {
    staticAnalyzed: true,
    previewable,
    patchable,
    // Static discovery NEVER promises independent verification without a mounted fixture + measurement!
    independentlyVerifiable: false,
    previewableScopes: previewable ? ["this-use"] : [],
    patchableScopes: patchable ? ["this-use"] : [],
    verifiableScopes: [],
    reasons: {
      ...(returnsNullOnly
        ? { preview: "Selected export statically returns null/undefined and mounts no visible UI." }
        : hasMissingCssModule
          ? { preview: "A CSS Module is missing from the tracked files." }
          : hasUnresolvedWholeProps
            ? { preview: "Unresolved imported prop types; worker must supply missing source files." }
            : {}),
      ...(!hasEditableProp
        ? { patch: "No scalar-editable public props discovered; styling/slot edits require code." }
        : !hasTrackedUsage
          ? { patch: "Static discovery has no tracked usage site; a generated example cannot authorize a this-use patch." }
          : {}),
      verify:
        "Static prop discovery alone cannot prove independent verification; requires a mounted fixture, matched usage, and verified runtime measurement.",
    },
  };

  return {
    analyzerVersion: STATIC_ANALYZER_VERSION,
    repoKey: input.repoKey,
    commitSha: input.commitSha,
    packageRoot,
    modulePath: safeModulePath,
    exportName: input.exportName,
    exportKind: sig.exportKind,
    resolvedModulePath: sig.declRelPath,
    ...(returnsNullOnly ? { returnsNullOnly: true } : {}),
    props,
    cvaRecipes,
    contexts,
    styleImports,
    missingFiles: workspace.missingFiles,
    diagnostics,
    capabilities: componentCapabilities,
  };
}
