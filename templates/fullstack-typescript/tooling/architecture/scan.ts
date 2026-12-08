import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { excludedDirectories, sourceExtensions } from "./layout.ts";

export interface ImportRecord {
  specifier: string;
  line: number;
  typeOnly: boolean;
  form: "import" | "export" | "dynamic" | "require";
  /** Imported or re-exported original names; "*" for namespace/wildcard. */
  names: string[];
}

export interface ReExport {
  exported: string;
  original: string;
  specifier: string;
}

/** Where an exported name comes from: a module specifier and its original name. */
export interface ExportOrigin {
  specifier: string;
  /** Original exported name, "default", or "*" for a whole module. */
  original: string;
}

/**
 * An exported name of this file and every import it is derived from, whether
 * by re-export, local export of an imported binding, alias or a declaration
 * that references an import. Used by ARCH-05 to find composition-only exports.
 */
export interface ExportRecord {
  exported: string;
  origins: ExportOrigin[];
}

/** import()/require() whose argument is not a string literal. */
export interface DynamicFinding {
  line: number;
  form: "import" | "require";
  /** Whitespace-normalised argument source text, for review. */
  expression: string;
  /** Stable approval identity: dynamic:<form>:<sha256 prefix of expression>. */
  identity: string;
}

export interface HttpFinding {
  identity: "global:fetch" | "global:XMLHttpRequest";
  line: number;
}

export interface SourceScan {
  imports: ImportRecord[];
  reExports: ReExport[];
  exportOrigins: ExportRecord[];
  http: HttpFinding[];
  dynamicUnresolved: DynamicFinding[];
}

export function dynamicIdentity(
  form: DynamicFinding["form"],
  expression: string,
): string {
  const digest = createHash("sha256").update(expression).digest("hex");
  return `dynamic:${form}:${digest.slice(0, 12)}`;
}

/** Every TypeScript source below apps/* and packages/*, read from the worktree. */
export function inventory(root: string): string[] {
  const files: string[] = [];
  function visit(relative: string) {
    for (const entry of readdirSync(join(root, relative), {
      withFileTypes: true,
    })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!excludedDirectories.has(entry.name)) visit(path);
      } else if (
        entry.isFile() &&
        sourceExtensions.some((extension) => entry.name.endsWith(extension))
      ) {
        files.push(path);
      }
    }
  }
  for (const top of ["apps", "packages"]) {
    for (const entry of readdirSync(join(root, top), {
      withFileTypes: true,
    })) {
      if (entry.isDirectory() && !excludedDirectories.has(entry.name))
        visit(`${top}/${entry.name}`);
    }
  }
  return files.sort();
}

const globals = new Set(["window", "globalThis", "self"]);
const watched = new Set(["fetch", "XMLHttpRequest"]);

function bindingNames(name: ts.BindingName, into: Set<string>) {
  if (ts.isIdentifier(name)) into.add(name.text);
  else
    for (const element of name.elements)
      if (ts.isBindingElement(element)) bindingNames(element.name, into);
}

function declaredIn(statements: readonly ts.Statement[]): Set<string> {
  const names = new Set<string>();
  for (const statement of statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations)
        bindingNames(declaration.name, names);
    } else if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement)) &&
      statement.name
    ) {
      names.add(statement.name.text);
    } else if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.name) names.add(clause.name.text);
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings))
        names.add(bindings.name.text);
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements) names.add(element.name.text);
    } else if (ts.isImportEqualsDeclaration(statement)) {
      names.add(statement.name.text);
    }
  }
  return names;
}

/** Lexical shadowing: parameters and declarations in enclosing scopes. */
function shadowed(node: ts.Node, name: string): boolean {
  for (let scope = node.parent; scope; scope = scope.parent) {
    const names = new Set<string>();
    if (ts.isSourceFile(scope) || ts.isModuleBlock(scope) || ts.isBlock(scope))
      for (const found of declaredIn(scope.statements)) names.add(found);
    if (ts.isCaseBlock(scope))
      for (const clause of scope.clauses)
        for (const found of declaredIn(clause.statements)) names.add(found);
    if (ts.isFunctionLike(scope)) {
      for (const parameter of scope.parameters)
        bindingNames(parameter.name, names);
      if (
        (ts.isFunctionExpression(scope) || ts.isFunctionDeclaration(scope)) &&
        scope.name
      )
        names.add(scope.name.text);
    }
    if (ts.isCatchClause(scope) && scope.variableDeclaration)
      bindingNames(scope.variableDeclaration.name, names);
    if (
      (ts.isForStatement(scope) ||
        ts.isForInStatement(scope) ||
        ts.isForOfStatement(scope)) &&
      scope.initializer &&
      ts.isVariableDeclarationList(scope.initializer)
    )
      for (const declaration of scope.initializer.declarations)
        bindingNames(declaration.name, names);
    if (names.has(name)) return true;
  }
  return false;
}

function inTypePosition(node: ts.Node): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isExpressionWithTypeArguments(current)) return false;
    if (ts.isTypeNode(current)) return true;
    if (ts.isStatement(current)) return false;
  }
  return false;
}

function stringLiteral(node: ts.Expression | undefined): string | undefined {
  return node &&
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined;
}

export function scanSource(path: string, text: string): SourceScan {
  const kind = path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
  const result: SourceScan = {
    imports: [],
    reExports: [],
    exportOrigins: [],
    http: [],
    dynamicUnresolved: [],
  };
  const line = (node: ts.Node) =>
    file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;

  function http(node: ts.Node, name: string) {
    result.http.push({
      identity: `global:${name}` as HttpFinding["identity"],
      line: line(node),
    });
  }

  function visit(node: ts.Node) {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const clause = node.importClause;
      const names: string[] = [];
      if (clause?.name) names.push("default");
      const bindings = clause?.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) names.push("*");
      if (bindings && ts.isNamedImports(bindings))
        for (const element of bindings.elements)
          names.push((element.propertyName ?? element.name).text);
      result.imports.push({
        specifier: node.moduleSpecifier.text,
        line: line(node),
        typeOnly:
          Boolean(clause?.isTypeOnly) ||
          (bindings !== undefined &&
            ts.isNamedImports(bindings) &&
            bindings.elements.length > 0 &&
            bindings.elements.every((element) => element.isTypeOnly)),
        form: "import",
        names,
      });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const names: string[] = [];
      const specifier = node.moduleSpecifier.text;
      if (!node.exportClause || ts.isNamespaceExport(node.exportClause)) {
        names.push("*");
        if (node.exportClause)
          result.reExports.push({
            exported: node.exportClause.name.text,
            original: "*",
            specifier,
          });
        else result.reExports.push({ exported: "*", original: "*", specifier });
      } else {
        for (const element of node.exportClause.elements) {
          const original = (element.propertyName ?? element.name).text;
          names.push(original);
          result.reExports.push({
            exported: element.name.text,
            original,
            specifier,
          });
        }
      }
      result.imports.push({
        specifier,
        line: line(node),
        typeOnly:
          node.isTypeOnly ||
          (node.exportClause !== undefined &&
            ts.isNamedExports(node.exportClause) &&
            node.exportClause.elements.length > 0 &&
            node.exportClause.elements.every((element) => element.isTypeOnly)),
        form: "export",
        names,
      });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      result.imports.push({
        specifier: node.moduleReference.expression.text,
        line: line(node),
        typeOnly: node.isTypeOnly,
        form: "require",
        names: ["*"],
      });
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const dynamic = callee.kind === ts.SyntaxKind.ImportKeyword;
      const required =
        ts.isIdentifier(callee) &&
        callee.text === "require" &&
        !shadowed(callee, "require");
      if (dynamic || required) {
        const specifier = stringLiteral(node.arguments[0]);
        if (specifier === undefined) {
          const form = dynamic ? "import" : "require";
          const expression = (node.arguments[0]?.getText(file) ?? "")
            .replace(/\s+/g, " ")
            .trim();
          result.dynamicUnresolved.push({
            line: line(node),
            form,
            expression,
            identity: dynamicIdentity(form, expression),
          });
        } else
          result.imports.push({
            specifier,
            line: line(node),
            typeOnly: false,
            form: dynamic ? "dynamic" : "require",
            names: ["*"],
          });
      }
    } else if (ts.isImportTypeNode(node)) {
      const argument = node.argument;
      if (
        ts.isLiteralTypeNode(argument) &&
        ts.isStringLiteral(argument.literal)
      )
        result.imports.push({
          specifier: argument.literal.text,
          line: line(node),
          typeOnly: true,
          form: "import",
          names: ["*"],
        });
    }

    if (ts.isIdentifier(node) && watched.has(node.text)) {
      const parent = node.parent;
      const isMember =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isBindingElement(parent) && parent.propertyName === node) ||
        ts.isPropertySignature(parent) ||
        ts.isMethodSignature(parent) ||
        ts.isImportSpecifier(parent) ||
        ts.isExportSpecifier(parent) ||
        ts.isQualifiedName(parent) ||
        ((ts.isVariableDeclaration(parent) ||
          ts.isParameter(parent) ||
          ts.isFunctionDeclaration(parent) ||
          ts.isBindingElement(parent)) &&
          parent.name === node);
      if (!isMember && !inTypePosition(node) && !shadowed(node, node.text))
        http(node, node.text);
    }
    if (
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    ) {
      const member = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : stringLiteral(node.argumentExpression);
      const target = node.expression;
      if (
        member &&
        watched.has(member) &&
        ts.isIdentifier(target) &&
        globals.has(target.text) &&
        !shadowed(target, target.text) &&
        !inTypePosition(node)
      )
        http(node, member);
    }
    if (
      ts.isBindingElement(node) &&
      ts.isObjectBindingPattern(node.parent) &&
      ts.isVariableDeclaration(node.parent.parent) &&
      !inTypePosition(node)
    ) {
      const source = node.parent.parent.initializer;
      const member = (node.propertyName ?? node.name).getText(file);
      if (
        watched.has(member) &&
        source &&
        ts.isIdentifier(source) &&
        globals.has(source.text) &&
        !shadowed(source, source.text)
      )
        http(node, member);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  result.exportOrigins = exportOrigins(file);
  return result;
}

// --- Export origins ----------------------------------------------------
//
// A deliberately small, syntactic symbol-origin analysis of one file. An
// exported name originates from every import binding referenced by the
// declaration that defines it (transitively through local top-level
// declarations). Shadowing and control flow are ignored, which can only
// over-approximate: a name is then treated as derived from the import.

function literalCall(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node)) return undefined;
  const callee = node.expression;
  const call =
    callee.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(callee) && callee.text === "require");
  return call ? stringLiteral(node.arguments[0]) : undefined;
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isAwaitExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current)
  )
    current = current.expression;
  return current;
}

function exportOrigins(file: ts.SourceFile): ExportRecord[] {
  const bindings = new Map<string, ExportOrigin>();
  const locals = new Map<string, ts.Node[]>();
  const local = (name: string, node: ts.Node) =>
    locals.set(name, [...(locals.get(name) ?? []), node]);
  const exported: { name: string; node: ts.Node; target?: string }[] = [];
  const records: ExportRecord[] = [];

  function declare(name: ts.BindingName, node: ts.Node, into: string[]) {
    if (ts.isIdentifier(name)) {
      local(name.text, node);
      into.push(name.text);
    } else
      for (const element of name.elements)
        if (ts.isBindingElement(element)) declare(element.name, node, into);
  }

  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
      const specifier = statement.moduleSpecifier.text;
      const clause = statement.importClause;
      if (clause?.name)
        bindings.set(clause.name.text, { specifier, original: "default" });
      const named = clause?.namedBindings;
      if (named && ts.isNamespaceImport(named))
        bindings.set(named.name.text, { specifier, original: "*" });
      if (named && ts.isNamedImports(named))
        for (const element of named.elements)
          bindings.set(element.name.text, {
            specifier,
            original: (element.propertyName ?? element.name).text,
          });
    } else if (
      ts.isImportEqualsDeclaration(statement) &&
      ts.isExternalModuleReference(statement.moduleReference) &&
      ts.isStringLiteral(statement.moduleReference.expression)
    ) {
      bindings.set(statement.name.text, {
        specifier: statement.moduleReference.expression.text,
        original: "*",
      });
    }
  }

  for (const statement of file.statements) {
    const isExport = Boolean(
      ts.canHaveModifiers(statement) &&
        ts
          .getModifiers(statement)
          ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword),
    );
    const isDefault = Boolean(
      ts.canHaveModifiers(statement) &&
        ts
          .getModifiers(statement)
          ?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword),
    );
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const names: string[] = [];
        declare(declaration.name, declaration, names);
        // const x = require("lit") / await import("lit") / const { a } = ...
        const initializer = declaration.initializer
          ? unwrap(declaration.initializer)
          : undefined;
        const specifier = initializer ? literalCall(initializer) : undefined;
        if (specifier !== undefined) {
          if (ts.isIdentifier(declaration.name))
            bindings.set(declaration.name.text, { specifier, original: "*" });
          else
            for (const element of declaration.name.elements)
              if (ts.isBindingElement(element) && ts.isIdentifier(element.name))
                bindings.set(element.name.text, {
                  specifier,
                  original: (element.propertyName ?? element.name).getText(
                    file,
                  ),
                });
        }
        if (isExport)
          for (const name of names) exported.push({ name, node: declaration });
      }
    } else if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement)) &&
      (statement.name || isDefault)
    ) {
      if (statement.name) local(statement.name.text, statement);
      if (isExport)
        exported.push({
          name: isDefault ? "default" : (statement.name?.text as string),
          node: statement,
        });
    } else if (ts.isExportAssignment(statement)) {
      exported.push({ name: "default", node: statement.expression });
    } else if (ts.isExportDeclaration(statement)) {
      if (statement.moduleSpecifier) {
        if (!ts.isStringLiteral(statement.moduleSpecifier)) continue;
        const specifier = statement.moduleSpecifier.text;
        const clause = statement.exportClause;
        if (!clause)
          records.push({
            exported: "*",
            origins: [{ specifier, original: "*" }],
          });
        else if (ts.isNamespaceExport(clause))
          records.push({
            exported: clause.name.text,
            origins: [{ specifier, original: "*" }],
          });
        else
          for (const element of clause.elements)
            records.push({
              exported: element.name.text,
              origins: [
                {
                  specifier,
                  original: (element.propertyName ?? element.name).text,
                },
              ],
            });
      } else if (
        statement.exportClause &&
        ts.isNamedExports(statement.exportClause)
      )
        for (const element of statement.exportClause.elements)
          exported.push({
            name: element.name.text,
            node: element,
            target: (element.propertyName ?? element.name).text,
          });
    }
  }

  function references(
    node: ts.Node,
    origins: Map<string, ExportOrigin>,
    visited: Set<ts.Node>,
  ) {
    if (visited.has(node)) return;
    visited.add(node);
    const specifier = literalCall(node);
    if (specifier !== undefined)
      origins.set(`${specifier}\0*`, { specifier, original: "*" });
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      const member =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isQualifiedName(parent) && parent.right === node);
      if (!member) {
        const binding = bindings.get(node.text);
        if (binding)
          origins.set(`${binding.specifier}\0${binding.original}`, binding);
        for (const declaration of locals.get(node.text) ?? [])
          references(declaration, origins, visited);
      }
      return;
    }
    ts.forEachChild(node, (child) => references(child, origins, visited));
  }

  for (const { name, node, target } of exported) {
    const origins = new Map<string, ExportOrigin>();
    if (target !== undefined) {
      const binding = bindings.get(target);
      if (binding)
        origins.set(`${binding.specifier}\0${binding.original}`, binding);
      const visited = new Set<ts.Node>();
      for (const declaration of locals.get(target) ?? [])
        references(declaration, origins, visited);
    } else references(node, origins, new Set());
    if (origins.size > 0)
      records.push({ exported: name, origins: [...origins.values()] });
  }
  return records;
}

export function scanFile(root: string, path: string): SourceScan {
  return scanSource(path, readFileSync(join(root, path), "utf8"));
}
