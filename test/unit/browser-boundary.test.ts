import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const guarded = new Set([
  'click', 'dblclick', 'tap', 'press', 'check', 'uncheck', 'setChecked',
  'selectOption', 'submit', 'requestSubmit', 'dispatchEvent',
]);
const nodeBlockListChecks = new Set([
  'specialUse.check(address, "ipv4")',
  'specialUse.check(address, "ipv6")',
  'globalV6.check(address, "ipv6")',
]);
const browserScriptArguments = new Map([
  ['evaluate', 0], ['evaluateHandle', 0], ['waitForFunction', 0], ['$eval', 1], ['$$eval', 1],
]);

function violations(file: string, contents: string): string[] {
  const source = ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  function report(node: ts.Node, operation: string): void {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    found.push(`${file}:${line + 1} ${operation}`);
  }
  function visit(node: ts.Node): void {
    const member = ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)
      ? node.propertyName ?? node.name
      : ts.isPropertyAccessExpression(node) ? node.name
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression : undefined;
    if (member && (ts.isIdentifier(member) || ts.isStringLiteralLike(member)) && guarded.has(member.text)) {
      const isNodeBlockList = file === path.join('src', 'net', 'public-destination.ts') &&
        ts.isCallExpression(node.parent) && nodeBlockListChecks.has(node.parent.getText(source));
      if (!isNodeBlockList) report(member, member.text);
    }
    if (member && (ts.isIdentifier(member) || ts.isStringLiteralLike(member)) &&
        ts.isCallExpression(node.parent) && node.parent.expression === node) {
      const index = browserScriptArguments.get(member.text);
      const arg = index === undefined ? undefined : node.parent.arguments[index];
      if (arg && !ts.isArrowFunction(arg) && !ts.isFunctionExpression(arg)) {
        report(arg, 'browser script must be an inline function');
      }
    }
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === 'createSubmitAuthority' &&
        ![path.join('src', 'browser', 'authorization.ts'), path.join('src', 'submission', 'gate.ts')].includes(file)) {
      report(node, 'submit authority is reserved for the submission gate');
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return found;
}

it('centralizes browser interactions in the guard', () => {
  const files = readdirSync('src', { recursive: true, encoding: 'utf8' });
  const found = files.flatMap((relative) => {
    const file = path.join('src', relative);
    if (!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(file) || file === path.join('src', 'browser', 'guard.ts')) return [];
    return violations(file, readFileSync(file, 'utf8'));
  });
  expect(found).toEqual([]);
});

it('restricts script strings and submit authority issuance', () => {
  expect(violations('src/driver.ts', [
    'page.evaluate("document.querySelector(\'button\').click()");',
    'page.$eval("button", `element => element.click()`);',
    'page.evaluate(() => document.title);',
    'import { createSubmitAuthority as authority } from "./authorization.ts";',
    'page.evaluate(script);',
    'auth["createSubmitAuthority"]();',
  ].join('\n'))).toEqual([
    'src/driver.ts:1 browser script must be an inline function',
    'src/driver.ts:2 browser script must be an inline function',
    'src/driver.ts:4 submit authority is reserved for the submission gate',
    'src/driver.ts:5 browser script must be an inline function',
    'src/driver.ts:6 submit authority is reserved for the submission gate',
  ]);
});

it('detects each prohibited operation, including optional and bracket access', () => {
  const contents = [...guarded].map((name) => `page.${name}();`).join('\n');
  expect(violations('example.ts', contents)).toHaveLength(guarded.size);
  expect(violations('example.ts', [
    'page.click();', 'target?.check();', "target['press']('Enter');",
    '// page.click()', 'const example = ".requestSubmit()"',
    'const { dblclick: alias } = page;',
  ].join('\n'))).toEqual(['example.ts:1 click', 'example.ts:2 check', 'example.ts:3 press', 'example.ts:6 dblclick']);
});
