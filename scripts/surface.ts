/**
 * Lists the SDK's exported names from the built declaration files of both entry points into the surface format
 * of conformance/tools/surface.py (CONTRACT.md: Names).
 *
 * Usage: node scripts/surface.ts --output .cache/surface.json
 *
 * It reads dist/index.d.ts and dist/testing.d.ts with the TypeScript 6 compiler API (TypeScript 7.0 has no
 * JavaScript API). Members tagged `@internal` and members keyed by a symbol aren't names, so they are skipped.
 * Arguments are each method's and function's parameters, plus the properties of a parameter named `options`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { argv, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import ts from 'typescript6';

interface Entry {
  readonly owner: readonly string[];
  readonly symbol: string;
  readonly kind: string;
}

const root = fileURLToPath(new URL('..', import.meta.url));
const entryPoints: readonly { readonly file: string; readonly owner: readonly string[] }[] = [
  { file: `${root}dist/index.d.ts`, owner: [] },
  { file: `${root}dist/testing.d.ts`, owner: ['alsoasked/testing'] },
];

const program = ts.createProgram(
  entryPoints.map((entry) => entry.file),
  {
    strict: true,
    noEmit: true,
    types: [],
    lib: ['lib.es2023.d.ts', 'lib.dom.d.ts'],
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  },
);
const checker = program.getTypeChecker();
const entries: Entry[] = [];
const parents: Record<string, string> = {};

function isInternal(node: ts.Node): boolean {
  return ts.getJSDocTags(node).some((tag) => tag.tagName.text === 'internal');
}

/** Returns a member's name, or undefined for a computed (symbol-keyed) or private member. */
function memberName(name: ts.PropertyName | undefined): string | undefined {
  if (name === undefined || ts.isComputedPropertyName(name) || ts.isPrivateIdentifier(name)) {
    return undefined;
  }
  return name.text;
}

function isStatic(node: ts.HasModifiers): boolean {
  return (ts.getModifiers(node) ?? []).some(
    (modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword,
  );
}

/**
 * Reports a signature's parameters, and the properties of an `options` parameter written inline as an object
 * type, as arguments. A named options type (`ClientOptions`, `SearchOptions`) lists its properties as members.
 */
function addArguments(
  owner: readonly string[],
  parameters: ts.NodeArray<ts.ParameterDeclaration>,
): void {
  for (const parameter of parameters) {
    if (ts.isIdentifier(parameter.name)) {
      entries.push({ owner, symbol: parameter.name.text, kind: 'parameter' });
      if (parameter.name.text === 'options') {
        const type = checker.getNonNullableType(checker.getTypeAtLocation(parameter));
        for (const property of checker.getPropertiesOfType(type)) {
          const inline = (property.declarations ?? []).some((declaration) =>
            ts.isTypeLiteralNode(declaration.parent),
          );
          if (inline) {
            entries.push({ owner, symbol: property.getName(), kind: 'option property' });
          }
        }
      }
    }
  }
}

/** Returns whether a class type has the global `Error` among its base types. */
function extendsError(type: ts.Type): boolean {
  if (!type.isClassOrInterface()) {
    return false;
  }
  return checker
    .getBaseTypes(type)
    .some((base) => base.getSymbol()?.getName() === 'Error' || extendsError(base));
}

function addClassMember(name: string, member: ts.ClassElement): void {
  if (ts.isConstructorDeclaration(member)) {
    entries.push({ owner: [name], symbol: 'constructor', kind: 'constructor' });
    addArguments([name, 'constructor'], member.parameters);
    return;
  }
  const symbol = memberName(member.name);
  if (symbol === undefined) {
    return;
  }
  if (ts.isMethodDeclaration(member)) {
    if (isStatic(member)) {
      entries.push({ owner: [name], symbol, kind: 'static method' });
    } else {
      entries.push({ owner: [name], symbol, kind: 'method' });
    }
    addArguments([name, symbol], member.parameters);
  } else if (ts.isGetAccessorDeclaration(member)) {
    entries.push({ owner: [name], symbol, kind: 'read-only property' });
  } else if (ts.isPropertyDeclaration(member)) {
    entries.push({ owner: [name], symbol, kind: 'property' });
  }
}

function addClass(name: string, owner: readonly string[], declaration: ts.ClassDeclaration): void {
  for (const clause of declaration.heritageClauses ?? []) {
    for (const type of clause.types) {
      const parent = type.expression.getText();
      if (parent !== 'Error') {
        parents[name] = parent;
      }
    }
  }
  if (extendsError(checker.getTypeAtLocation(declaration))) {
    entries.push({ owner, symbol: name, kind: 'error class' });
  } else {
    entries.push({ owner, symbol: name, kind: 'class' });
  }
  for (const member of declaration.members.filter((element) => !isInternal(element))) {
    addClassMember(name, member);
  }
}

function addInterface(
  name: string,
  owner: readonly string[],
  declaration: ts.InterfaceDeclaration,
): void {
  // Option, input and request types are `type` rows in names.json; the other interfaces are models.
  if (name.endsWith('Options') || name.endsWith('Inputs') || name.endsWith('Request')) {
    entries.push({ owner, symbol: name, kind: 'type' });
  } else {
    entries.push({ owner, symbol: name, kind: 'model' });
  }
  for (const member of declaration.members.filter((element) => !isInternal(element))) {
    const symbol = memberName(member.name);
    if (symbol !== undefined && ts.isMethodSignature(member)) {
      entries.push({ owner: [name], symbol, kind: 'method' });
    } else if (symbol !== undefined) {
      entries.push({ owner: [name], symbol, kind: 'property' });
    }
  }
}

function addFunctions(
  name: string,
  owner: readonly string[],
  declarations: readonly ts.FunctionDeclaration[],
): void {
  entries.push({ owner, symbol: name, kind: 'free function' });
  for (const declaration of declarations) {
    addArguments([...owner, name], declaration.parameters);
  }
}

/** An enum-like constant object: the object is the enum, its properties the enum cases. */
function addConstant(
  name: string,
  owner: readonly string[],
  declaration: ts.VariableDeclaration,
): void {
  entries.push({ owner, symbol: name, kind: 'enum' });
  for (const member of checker.getPropertiesOfType(checker.getTypeAtLocation(declaration))) {
    entries.push({ owner: [name], symbol: member.getName(), kind: 'enum case' });
  }
}

function addExport(exported: ts.Symbol, owner: readonly string[]): void {
  let symbol = exported;
  if ((exported.getDeclarations() ?? []).some((node) => ts.isExportSpecifier(node))) {
    symbol = checker.getAliasedSymbol(exported);
  }
  const name = exported.getName();
  const declarations = symbol.getDeclarations() ?? [];
  const classDeclaration = declarations.find(ts.isClassDeclaration);
  const interfaceDeclaration = declarations.find(ts.isInterfaceDeclaration);
  const functions = declarations.filter(ts.isFunctionDeclaration);
  const variable = declarations.find(ts.isVariableDeclaration);
  if (classDeclaration !== undefined) {
    addClass(name, owner, classDeclaration);
  } else if (interfaceDeclaration !== undefined) {
    addInterface(name, owner, interfaceDeclaration);
  } else if (functions.length > 0) {
    addFunctions(name, owner, functions);
  } else if (variable === undefined) {
    entries.push({ owner, symbol: name, kind: 'type' });
  } else {
    addConstant(name, owner, variable);
  }
}

for (const entryPoint of entryPoints) {
  const source = program.getSourceFile(entryPoint.file);
  const moduleSymbol = source && checker.getSymbolAtLocation(source);
  if (moduleSymbol === undefined) {
    throw new Error(`${entryPoint.file} isn't built; run \`yarn build\` first`);
  }
  if (entryPoint.owner.length > 0) {
    entries.push({ owner: [], symbol: entryPoint.owner.join('/'), kind: 'subpath export' });
  }
  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    addExport(exported, entryPoint.owner);
  }
}

const text = `${JSON.stringify({ language: 'typescript', entries, parents }, null, 2)}\n`;
const {
  values: { output },
} = parseArgs({ args: argv.slice(2), options: { output: { type: 'string' } } });
if (output === undefined) {
  stdout.write(text);
} else {
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, text);
}
