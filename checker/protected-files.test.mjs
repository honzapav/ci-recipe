import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  evaluate,
  yamlApi,
  globToRegExp,
  onlyRemoves,
  parseConfig,
  parseNameStatus,
} from './protected-files.mjs';

const noRead = () => {
  throw new Error('read not expected');
};

const run = (diff, config = {}, read = noRead) =>
  evaluate(parseNameStatus(diff), parseConfig(JSON.stringify(config)), read);

test('globs', () => {
  assert.ok(globToRegExp('supabase/migrations/*.sql').test('supabase/migrations/1_a.sql'));
  assert.ok(!globToRegExp('supabase/migrations/*.sql').test('supabase/migrations/x/1.sql'));
  assert.ok(globToRegExp('.github/workflows/**').test('.github/workflows/ci.yml'));
  assert.ok(globToRegExp('docs/**/*.md').test('docs/a.md'));
  assert.ok(globToRegExp('docs/**/*.md').test('docs/a/b/c.md'));
  assert.ok(globToRegExp('migrations/????.sql').test('migrations/0001.sql'));
  assert.ok(!globToRegExp('a.json').test('aXjson'));
});

test('workflows and the config are always protected, adding included', () => {
  const r = run('A\t.github/workflows/new.yml\nM\t.github/protected-files.json\nM\tsrc/a.ts');
  assert.deepEqual(
    r.approvable.map((f) => f.path),
    ['.github/workflows/new.yml', '.github/protected-files.json'],
  );
  assert.equal(r.blocked.length, 0);
});

test('immutable: adding passes, editing or deleting needs the label', () => {
  const cfg = { immutable: ['supabase/migrations/*.sql'] };
  const r = run('A\tsupabase/migrations/2.sql\nM\tsupabase/migrations/1.sql\nD\tsupabase/migrations/0.sql', cfg);
  assert.deepEqual(
    r.approvable.map((f) => f.path),
    ['supabase/migrations/1.sql', 'supabase/migrations/0.sql'],
  );
});

test('never: editing is blocked regardless of the label, adding passes', () => {
  const r = run('M\tdocs/spec.md\nA\tdocs/new.md', { never: ['docs/*.md'] });
  assert.deepEqual(r.blocked.map((f) => f.path), ['docs/spec.md']);
  assert.equal(r.approvable.length, 0);
});

test('generated: deletion blocked, modification goes to the generator check', () => {
  const r = run('M\tsrc/tokens.css\nD\tsrc/old.css', { generated: ['src/*.css'] });
  assert.deepEqual(r.generated, ['src/tokens.css']);
  assert.deepEqual(r.blocked.map((f) => f.path), ['src/old.css']);
});

test('generated cannot shadow an always-protected path', () => {
  const r = run('M\t.github/workflows/ci.yml', { generated: ['.github/workflows/*.yml'] });
  assert.deepEqual(r.approvable.map((f) => f.path), ['.github/workflows/ci.yml']);
  assert.deepEqual(r.generated, []);
});

test('shrinkOnly: removing passes, adding needs the label', () => {
  const files = {
    'w.json': { before: '{"a":[1,2],"b":1}', after: '{"a":[2]}' },
    'x.json': { before: '[1]', after: '[1,2]' },
  };
  const r = run('M\tw.json\nM\tx.json', { shrinkOnly: ['*.json'] }, (p) => files[p]);
  assert.deepEqual(r.approvable.map((f) => f.path), ['x.json']);
});

test('onlyRemoves', () => {
  assert.ok(onlyRemoves({ a: 1, b: 2 }, { a: 1 }));
  assert.ok(!onlyRemoves({ a: 1 }, { a: 2 }));
  assert.ok(!onlyRemoves([1], [1, 1]));
});

test('config validation', () => {
  assert.throws(() => parseConfig('{"immutabel": []}'), /unknown key/);
  assert.throws(() => parseConfig('{"never": "x"}'), /array/);
  assert.throws(() => parseConfig('[]'), /object/);
  assert.deepEqual(parseConfig(null).never, []);
  assert.deepEqual(parseConfig('{"$comment": "x"}').immutable, []);
});

const parseYaml = yamlApi(await import('yaml'));

test('shrinkOnly with a key: only that YAML key must shrink', () => {
  const ws = (...ghsas) =>
    `packages:\n  - studio\noverrides:\n  ws: 8.23.0\nauditConfig:\n  ignoreGhsas:\n${ghsas.map((g) => `    - ${g}\n`).join('')}`;
  const cfg = { shrinkOnly: [{ path: 'pnpm-workspace.yaml', key: 'auditConfig' }] };
  const check = (before, after, status = 'M') =>
    evaluate(
      parseNameStatus(`${status}\tpnpm-workspace.yaml`),
      parseConfig(JSON.stringify(cfg)),
      () => ({ before, after }),
      parseYaml,
    ).approvable.length;
  const before = ws('GHSA-1', 'GHSA-2');
  assert.equal(check(before, ws('GHSA-2')), 0, 'removing an entry passes');
  assert.equal(check(before, before.replace('ws: 8.23.0', 'ws: 8.24.0')), 0, 'outside the key passes');
  assert.equal(check(before, ws('GHSA-1', 'GHSA-2', 'GHSA-3')), 1, 'a new entry needs the label');
  for (const after of [
    before.replace('auditConfig:\n', 'auditConfig:\n# comment\n') + '    - GHSA-3\n',
    before.replace('auditConfig:\n', 'auditConfig:\n\n') + '    - GHSA-3\n',
    `${before}    # only a comment\n    - GHSA-3\n`,
  ]) {
    assert.equal(check(before, after), 1, 'a comment or blank line does not hide a new entry');
  }
  assert.equal(check(before, `${before}auditConfig:\n  ignoreGhsas: []\n`), 1, 'duplicate key');
  assert.equal(check(before, `${before}  - : [\n`), 1, 'invalid YAML');
  assert.equal(check(before, '', 'D'), 1, 'deleting the file needs the label');
});

test('shrinkOnly: a YAML file without a parser counts as a change', () => {
  const r = evaluate(
    parseNameStatus('M\tw.yaml'),
    parseConfig('{"shrinkOnly": ["w.yaml"]}'),
    () => ({ before: 'a: [1]\n', after: 'a: []\n' }),
  );
  assert.deepEqual(r.approvable.map((f) => f.path), ['w.yaml']);
});

test('shrinkOnly: a whole YAML document may only shrink', () => {
  const r = evaluate(
    parseNameStatus('M\tw.yml\nM\tx.yml'),
    parseConfig('{"shrinkOnly": ["*.yml"]}'),
    (p) => ({ 'w.yml': { before: 'a: [1, 2]\n', after: 'a: [2]\n' }, 'x.yml': { before: 'a: 1\n', after: 'a: 2\n' } })[p],
    parseYaml,
  );
  assert.deepEqual(r.approvable.map((f) => f.path), ['x.yml']);
});

test('config validation of shrinkOnly entries', () => {
  assert.deepEqual(parseConfig('{"shrinkOnly": ["a.json", {"path": "b.yaml", "key": "k"}]}').shrinkOnly, [
    { path: 'a.json', key: null },
    { path: 'b.yaml', key: 'k' },
  ]);
  assert.throws(() => parseConfig('{"shrinkOnly": [{"path": "b.yaml"}]}'), /shrinkOnly/);
  assert.throws(() => parseConfig('{"shrinkOnly": [{"path": "b.yaml", "key": "k", "x": 1}]}'), /shrinkOnly/);
  assert.throws(() => parseConfig('{"shrinkOnly": "a.json"}'), /array/);
});

test('git diff -z: non-ASCII and quoted paths still match the rules', () => {
  const dir = mkdtempSync(join(tmpdir(), 'protected-files-'));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
  try {
    git('init', '-q');
    writeFileSync(join(dir, 'a.txt'), 'a\n');
    git('add', '-A');
    git('commit', '-qm', 'base');
    mkdirSync(join(dir, '.github/workflows'), { recursive: true });
    writeFileSync(join(dir, '.github/workflows/é.yml'), 'name: x\n');
    writeFileSync(join(dir, '.github/workflows/a "quoted" name.yml'), 'name: y\n');
    git('add', '-A');
    git('commit', '-qm', 'change');
    const changes = parseNameStatus(git('diff', '--name-status', '--no-renames', '-z', 'HEAD~1', 'HEAD'));
    const r = evaluate(changes, parseConfig(null), noRead);
    assert.deepEqual(r.approvable.map((f) => f.path).sort(), [
      '.github/workflows/a "quoted" name.yml',
      '.github/workflows/é.yml',
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('shrinkOnly with a key: merge keys and aliases cannot hide an entry', () => {
  const cfg = parseConfig('{"shrinkOnly": [{"path": "w.yaml", "key": "auditConfig"}]}');
  const check = (before, after) =>
    evaluate(parseNameStatus('M\tw.yaml'), cfg, () => ({ before, after }), parseYaml).approvable.length;
  const before = 'auditConfig:\n  ignoreGhsas: [A]\n';
  // The key moves into a merged mapping with a new entry.
  assert.equal(check(before, 'extra: &x\n  ignoreGhsas: [A, B]\n<<: {auditConfig: *x}\n'), 1);
  assert.equal(check(before, '<<: {auditConfig: {ignoreGhsas: [A, B]}}\n'), 1);
  // The key disappears while a merge key brings it back.
  assert.equal(check(before, 'base: &b {auditConfig: {ignoreGhsas: [A, B]}}\n<<: *b\n'), 1);
  // An alias at the top level.
  assert.equal(check(before, 'x: &x {ignoreGhsas: [A]}\nauditConfig: *x\n'), 1);
  assert.equal(check(before, 'auditConfig:\n  ignoreGhsas: []\n'), 0, 'plain removal still passes');
});

test('shrinkOnly: merge keys are resolved for a whole YAML document', () => {
  const r = evaluate(
    parseNameStatus('M\tw.yaml'),
    parseConfig('{"shrinkOnly": ["w.yaml"]}'),
    () => ({ before: 'a: [1]\n', after: 'a: [1]\n<<: {b: [2]}\n' }),
    parseYaml,
  );
  assert.deepEqual(r.approvable.map((f) => f.path), ['w.yaml']);
});

test('shrinkOnly with a key: a document that is not a mapping is a change', () => {
  for (const [path, before, after] of [
    ['w.yaml', 'auditConfig: {ignoreGhsas: [A]}\n', '- auditConfig\n'],
    ['w.yaml', 'auditConfig: {ignoreGhsas: [A]}\n', 'just text\n'],
    ['w.json', '{"k": [1]}', '[]'],
    ['w.json', '[]', '{"k": [1]}'],
  ]) {
    const r = evaluate(
      parseNameStatus(`M\t${path}`),
      parseConfig(JSON.stringify({ shrinkOnly: [{ path, key: 'k' }, { path: 'w.yaml', key: 'auditConfig' }] })),
      () => ({ before, after }),
      parseYaml,
    );
    assert.deepEqual(r.approvable.map((f) => f.path), [path], `${path}: ${after}`);
  }
});

test('shrinkOnly: a type change (file to symlink) always needs the label', () => {
  const read = () => ({ before: '{"a": [1, 2]}', after: '{"a": [1]}' });
  const r = evaluate(parseNameStatus('T\tw.json'), parseConfig('{"shrinkOnly": ["w.json"]}'), read, parseYaml);
  assert.deepEqual(r.approvable.map((f) => f.path), ['w.json']);
});
