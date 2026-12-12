import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  ABSENT,
  DELETED,
  approvalCarries,
  evaluate,
  fingerprint,
  fingerprintAt,
  sameFingerprint,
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

test('fingerprint: paths that need the label, sorted, with their content', () => {
  const blobs = { '.github/workflows/b.yml': 'b1', '.github/workflows/a.yml': 'a1' };
  const baseBlobs = { '.github/workflows/b.yml': 'b0', 'zizmor.yml': 'z0' };
  const print = fingerprint(
    parseNameStatus('M\t.github/workflows/b.yml\nM\tsrc/a.ts\nA\t.github/workflows/a.yml\nD\tzizmor.yml'),
    parseConfig(null),
    noRead,
    null,
    (path) => baseBlobs[path] ?? null,
    (path) => blobs[path] ?? null,
  );
  assert.deepEqual(print, [
    { path: '.github/workflows/a.yml', base: ABSENT, blob: 'a1' },
    { path: '.github/workflows/b.yml', base: 'b0', blob: 'b1' },
    { path: 'zizmor.yml', base: 'z0', blob: DELETED },
  ]);
  assert.ok(sameFingerprint(print, structuredClone(print)));
  assert.ok(sameFingerprint([], []));
  assert.ok(!sameFingerprint(print, print.slice(1)), 'a path is gone');
  assert.ok(!sameFingerprint(print, [{ ...print[0], blob: 'a2' }, ...print.slice(1)]), 'content differs');
  assert.ok(!sameFingerprint(print, [print[0], { ...print[1], base: 'b9' }, print[2]]), 'the base side differs');
  const noBase = print.map(({ path, blob }) => ({ path, blob }));
  assert.ok(!sameFingerprint(noBase, noBase), 'a side that was not determined never matches');
  assert.throws(
    () =>
      fingerprint(parseNameStatus('M\tzizmor.yml'), parseConfig(null), noRead, null, () => {
        throw new Error('unreadable');
      }, () => 'z1'),
    /unreadable/,
  );
  assert.ok(!sameFingerprint(print, null), 'a truncated or unreadable side never matches');
  assert.ok(!sameFingerprint(null, null));
});

// A repository with the base branch `main` and the pull request branch `pr`,
// which already changes a workflow (always protected) and a source file.
async function withPullRequest(body) {
  const dir = mkdtempSync(join(tmpdir(), 'protected-files-'));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
      cwd: dir,
      encoding: 'utf8',
    }).trim();
  const commit = (message, files = {}) => {
    for (const [path, text] of Object.entries(files)) {
      if (text === null) {
        rmSync(join(dir, path));
      } else {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), text);
      }
    }
    git('add', '-A');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-q', '-b', 'main');
    commit('base', {
      '.github/protected-files.json': '{"approval": ["scripts/guard.mjs"], "shrinkOnly": ["waivers.json"]}\n',
      '.github/workflows/ci.yml': 'name: ci\n\non: push\n\njobs: {}\n',
      'scripts/guard.mjs': 'export {};\n',
      'waivers.json': '{"ignore": ["a", "b", "c"]}\n',
      'src/a.ts': 'a\n',
    });
    git('checkout', '-q', '-b', 'pr');
    const approved = commit('approved', {
      '.github/workflows/ci.yml': 'name: ci (pr)\n\non: push\n\njobs: {}\n',
      'src/a.ts': 'a2\n',
    });
    await body({
      dir,
      git,
      commit,
      approved,
      carries: async (before, head) => (await approvalCarries('main', before, head, dir)).carries,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('approval: a push that changes only unprotected files keeps it', () =>
  withPullRequest(async ({ dir, commit, approved, carries }) => {
    const head = commit('fix', { 'src/a.ts': 'a3\n', 'src/new.ts': 'n\n' });
    assert.equal(await carries(approved, head), true);
    assert.deepEqual(
      (await fingerprintAt('main', head, dir)).map(({ path }) => path),
      ['.github/workflows/ci.yml'],
    );
  }));

test('approval: merging the base into the branch without a protected change keeps it', () =>
  withPullRequest(async ({ git, commit, approved, carries }) => {
    git('checkout', '-q', 'main');
    commit('base moves', { 'src/b.ts': 'b\n', '.github/workflows/other.yml': 'name: other\n' });
    git('checkout', '-q', 'pr');
    git('merge', '-q', '--no-edit', 'main');
    assert.equal(await carries(approved, git('rev-parse', 'HEAD')), true);
  }));

test('approval: changed content of a protected file revokes it', () =>
  withPullRequest(async ({ commit, approved, carries }) => {
    const head = commit('workflow again', { '.github/workflows/ci.yml': 'name: ci (pr 2)\n\non: push\n\njobs: {}\n' });
    assert.equal(await carries(approved, head), false);
  }));

test('approval: the base changing a protected file of the pull request revokes it after the merge', () =>
  withPullRequest(async ({ git, commit, approved, carries }) => {
    git('checkout', '-q', 'main');
    commit('base edits the workflow', { '.github/workflows/ci.yml': 'name: ci\n\non: push\n\njobs: {a: {}}\n' });
    git('checkout', '-q', 'pr');
    git('merge', '-q', '--no-edit', 'main');
    assert.equal(await carries(approved, git('rev-parse', 'HEAD')), false);
  }));

test('approval: the same content on the head over a changed base revokes it', () =>
  withPullRequest(async ({ dir, git, commit, approved, carries }) => {
    git('checkout', '-q', 'main');
    commit('base edits the workflow', { '.github/workflows/ci.yml': 'name: ci\n\non: push\n\njobs: {a: {}}\n' });
    git('checkout', '-q', 'pr');
    // The pull request's version wins: the head blob stays, the newer base change is reverted.
    git('merge', '-q', '--no-commit', 'main');
    git('checkout', approved, '--', '.github/workflows/ci.yml');
    const head = commit('merge, keeping the workflow of the pull request');
    const [was, is] = [await fingerprintAt('main', approved, dir), await fingerprintAt('main', head, dir)];
    assert.deepEqual(was.map(({ path, blob }) => [path, blob]), is.map(({ path, blob }) => [path, blob]));
    assert.notEqual(was[0].base, is[0].base);
    assert.equal(await carries(approved, head), false);
    const result = await approvalCarries('main', approved, head, dir);
    assert.match(result.reason, /\.github\/workflows\/ci\.yml/);
  }));

test('approval: a new protected path revokes it', () =>
  withPullRequest(async ({ commit, approved, carries }) => {
    assert.equal(await carries(approved, commit('new workflow', { '.github/workflows/new.yml': 'name: n\n' })), false);
    assert.equal(await carries(approved, commit('listed path', { 'scripts/guard.mjs': 'export default 1;\n' })), false);
  }));

test('approval: a protected path that is no longer changed revokes it', () =>
  withPullRequest(async ({ commit, approved, carries }) => {
    const head = commit('revert the workflow', { '.github/workflows/ci.yml': 'name: ci\n\non: push\n\njobs: {}\n' });
    assert.equal(await carries(approved, head), false);
  }));

test('approval: a deleted or renamed protected file revokes it, a rename counts on both paths', () =>
  withPullRequest(async ({ dir, git, commit, approved, carries }) => {
    git('mv', '.github/workflows/ci.yml', '.github/workflows/renamed.yml');
    const head = commit('rename');
    assert.equal(await carries(approved, head), false);
    const print = await fingerprintAt('main', head, dir);
    assert.deepEqual(
      print.map(({ path, blob }) => [path, blob === DELETED]),
      [
        ['.github/workflows/ci.yml', true],
        ['.github/workflows/renamed.yml', false],
      ],
    );
    const next = commit('unrelated', { 'src/a.ts': 'a4\n' });
    assert.equal(await carries(head, next), true, 'the same deletion and addition later');
  }));

test('approval: a mode change of a protected file revokes it', () =>
  withPullRequest(async ({ dir, commit, approved, carries }) => {
    chmodSync(join(dir, '.github/workflows/ci.yml'), 0o755);
    assert.equal(await carries(approved, commit('mode')), false);
  }));

test('approval: shrinkOnly is in the protected part only when the file does not purely shrink', () =>
  withPullRequest(async ({ dir, commit, approved, carries }) => {
    const shrunk = commit('remove a waiver', { 'waivers.json': '{"ignore": ["a", "b"]}\n' });
    assert.equal(await carries(approved, shrunk), true);
    const shrunkMore = commit('remove another', { 'waivers.json': '{"ignore": ["a"]}\n' });
    assert.equal(await carries(shrunk, shrunkMore), true);
    const grown = commit('add a waiver', { 'waivers.json': '{"ignore": ["a", "x"]}\n' });
    assert.equal(await carries(shrunkMore, grown), false);
    assert.deepEqual(
      (await fingerprintAt('main', grown, dir)).map(({ path }) => path),
      ['.github/workflows/ci.yml', 'waivers.json'],
    );
    const grownMore = commit('add another', { 'waivers.json': '{"ignore": ["a", "x", "y"]}\n' });
    assert.equal(await carries(grown, grownMore), false);
  }));

test('approval: a previous head that cannot be read revokes it', () =>
  withPullRequest(async ({ dir, git, commit, approved, carries }) => {
    const head = commit('fix', { 'src/a.ts': 'a3\n' });
    assert.equal(await carries('f'.repeat(40), head), false, 'not in the repository (force-push)');
    assert.equal(await carries('0'.repeat(40), head), false, 'no previous head');
    assert.equal(await carries('', head), false);
    assert.equal(await carries('pr~1', head), false, 'a ref name is not accepted');
    assert.equal(await carries(approved, 'f'.repeat(40)), false);
    assert.equal(await carries(git('rev-parse', 'HEAD^{tree}'), head), false, 'not a commit');
    assert.equal((await approvalCarries('no-such-base', approved, head, dir)).carries, false, 'no base to find the merge base with');
    git('checkout', '-q', '--orphan', 'elsewhere');
    const unrelated = commit('unrelated history', { 'x.txt': 'x\n' });
    assert.equal(await carries(unrelated, head), false, 'no merge base with the base branch');
  }));

test('approval: an invalid protected-files list on the base revokes it', () =>
  withPullRequest(async ({ git, commit, approved, carries }) => {
    const head = commit('fix', { 'src/a.ts': 'a3\n' });
    assert.equal(await carries(approved, head), true);
    git('checkout', '-q', 'main');
    commit('broken list', { '.github/protected-files.json': '{"approval": [' });
    assert.equal(await carries(approved, head), false);
    commit('no list', { '.github/protected-files.json': null });
    assert.equal(await carries(approved, head), true, 'without a list the always-protected paths apply');
  }));

test('the workflow only ever removes the approval label', () => {
  const workflow = readFileSync(new URL('../.github/workflows/protected-files.yml', import.meta.url), 'utf8');
  const steps = workflow.split('\n').filter((line) => !/^\s*(#|\/\/)/.test(line));
  const labelWrites = steps.filter((line) => /add-label|remove-label|\/labels|addLabels/.test(line));
  assert.deepEqual(
    labelWrites.map((line) => line.trim()),
    ['gh pr edit "$PR" --repo "$REPO" --remove-label human-approved'],
  );
  const condition = steps.find((line) => line.includes('HUMAN_APPROVED:'));
  assert.match(condition, /contains\(github\.event\.pull_request\.labels\.\*\.name, 'human-approved'\) && \(/);
});
