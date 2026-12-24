import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { routeListed } from './harness/routes.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/** Every method and path the window asks for, with `{}` where only the running app knows. */
function calls(): { at: string; method: string; path: string }[] {
  const config = ts.parseJsonConfigFileContent(
    ts.readConfigFile(root + 'tsconfig.json', (file) => ts.sys.readFile(file)).config,
    ts.sys,
    root,
  );
  const mine = config.fileNames.filter(
    (file) => /apps\/desktop\/(ui|bridge)\//.test(file) && !file.endsWith('.test.ts'),
  );
  const program = ts.createProgram(mine, config.options);
  const checker = program.getTypeChecker();

  const join = (a: string[], b: string[]) => a.flatMap((x) => b.map((y) => x + y));
  function values(node: ts.Expression, bound: Map<ts.Symbol, string[]>): string[] {
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isParenthesizedExpression(node)) return values(node.expression, bound);
    if (ts.isConditionalExpression(node))
      return [...values(node.whenTrue, bound), ...values(node.whenFalse, bound)];
    if (ts.isTemplateExpression(node))
      return node.templateSpans.reduce(
        (all, span) => join(join(all, values(span.expression, bound)), [span.literal.text]),
        [node.head.text],
      );
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
      return join(values(node.left, bound), values(node.right, bound));
    const symbol = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node) : undefined;
    const given = symbol && bound.get(symbol);
    if (given) return given;
    const passed = symbol && throughWrapper(symbol);
    if (passed) return passed;
    const type = checker.getTypeAtLocation(node);
    const options = type.isUnion() ? type.types : [type];
    if (options.every((one) => one.isStringLiteral())) return options.map((one) => one.value);
    const declared = symbol?.valueDeclaration;
    if (declared && ts.isVariableDeclaration(declared) && declared.initializer)
      return values(declared.initializer, bound);
    // A helper that builds a path, such as `route(id)`.
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const helper = checker.getSymbolAtLocation(node.expression)?.valueDeclaration;
      const made =
        helper && ts.isVariableDeclaration(helper) ? helper.initializer : (undefined as never);
      if (made && ts.isArrowFunction(made) && !ts.isBlock(made.body)) {
        const inner = new Map(bound);
        made.parameters.forEach((parameter, index) => {
          const name = checker.getSymbolAtLocation(parameter.name);
          const passed = node.arguments[index] ?? parameter.initializer;
          if (name && passed) inner.set(name, values(passed, bound));
        });
        return values(made.body, inner);
      }
    }
    return ['{}'];
  }

  /** A local `post(path)` around `request`: every value it is called with in its file. */
  function throughWrapper(symbol: ts.Symbol): string[] | undefined {
    const parameter = symbol.valueDeclaration;
    if (!parameter || !ts.isParameter(parameter)) return;
    const wrapper = parameter.parent;
    const name = ts.isArrowFunction(wrapper) && ts.isVariableDeclaration(wrapper.parent);
    if (!name || checker.getTypeAtLocation(parameter).isUnion()) return;
    const index = wrapper.parameters.indexOf(parameter);
    const wanted = checker.getSymbolAtLocation((wrapper.parent as ts.VariableDeclaration).name);
    const all: string[] = [];
    const visit = (node: ts.Node): void => {
      ts.forEachChild(node, visit);
      if (ts.isCallExpression(node) && checker.getSymbolAtLocation(node.expression) === wanted)
        all.push(...values(node.arguments[index]!, new Map()));
    };
    visit(wrapper.getSourceFile());
    return all.length ? all : undefined;
  }

  const found: { at: string; method: string; path: string }[] = [];
  for (const file of program.getSourceFiles()) {
    if (!mine.includes(file.fileName)) continue;
    const visit = (node: ts.Node): void => {
      ts.forEachChild(node, visit);
      if (!ts.isCallExpression(node) || node.arguments.length < 2) return;
      const callee = ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name
        : node.expression;
      if (!ts.isIdentifier(callee) || !/^(request|integrationRequest)$/.test(callee.text)) return;
      const [method, path] = node.arguments as unknown as [ts.Expression, ts.Expression];
      const methods = values(method, new Map());
      const paths = values(path, new Map());
      // An arrow handed over only passes a request on: the calls it makes are read instead.
      const arrow = node.parent;
      if (ts.isArrowFunction(arrow) && ts.isCallExpression(arrow.parent)) {
        if (paths.join() === '{}') return;
      }
      const line = file.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      for (const one of methods)
        for (const where of paths)
          found.push({
            at: `${file.fileName.slice(root.length)}:${line}`,
            method: one,
            path: where,
          });
    };
    visit(file);
  }
  return found;
}

test('every route the window calls is one the desktop host takes', () => {
  const found = calls();
  assert.ok(found.length > 80, `Only ${found.length} calls were found.`);
  assert.deepEqual(
    found.filter(({ method, path }) => !routeListed(method, path)),
    [],
  );
});
