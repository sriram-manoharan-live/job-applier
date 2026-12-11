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

function violations(file: string, contents: string): string[] {
  const source = ts.createSourceFile(file, contents, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  function visit(node: ts.Node): void {
    const member = ts.isPropertyAccessExpression(node) ? node.name
      : ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
        ? node.argumentExpression : undefined;
    if (member && guarded.has(member.text)) {
      const isNodeBlockList = file === path.join('src', 'net', 'public-destination.ts') &&
        ts.isCallExpression(node.parent) && nodeBlockListChecks.has(node.parent.getText(source));
      const { line } = source.getLineAndCharacterOfPosition(member.getStart(source));
      if (!isNodeBlockList) found.push(`${file}:${line + 1} ${member.text}`);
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

it('detects each prohibited operation, including optional and bracket access', () => {
  const contents = [...guarded].map((name) => `page.${name}();`).join('\n');
  expect(violations('example.ts', contents)).toHaveLength(guarded.size);
  expect(violations('example.ts', [
    'page.click();', 'target?.check();', "target['press']('Enter');",
    '// page.click()', 'const example = ".requestSubmit()"',
  ].join('\n'))).toEqual(['example.ts:1 click', 'example.ts:2 check', 'example.ts:3 press']);
});
