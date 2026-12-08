import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evaluate,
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
