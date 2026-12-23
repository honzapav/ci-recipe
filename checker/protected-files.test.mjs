import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  WAITING_FOR_APPROVAL,
  exitCode,
  ABSENT,
  DELETED,
  approvalCarries,
  evaluate,
  fingerprint,
  fingerprintAt,
  isReleasePullRequest,
  sameFingerprint,
  versionOnly,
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

// Release pull requests of release-please: version-only changes of "approval" paths.

const tauri = (version, productName = 'App') =>
  `{\n  "productName": "${productName}",\n  "version": "${version}",\n  "identifier": "com.example.app",\n  "plugins": {\n    "updater": { "version": "2" }\n  }\n}\n`;
const pkg = (version) => `{\n  "name": "app",\n  "version": "${version}",\n  "scripts": {\n    "build": "vite build"\n  }\n}\n`;
const cargo = (version, edition = '2021') =>
  `[package]\nname = "app"\nversion = "${version}"\nedition = "${edition}"\n\n[dependencies]\nserde = { version = "1" }\n`;

test('versionOnly: JSON passes only a changed top-level "version" line', () => {
  assert.ok(versionOnly('apps/desktop/tauri.conf.json', { before: tauri('1.2.3'), after: tauri('1.3.0') }));
  assert.ok(versionOnly('package.json', { before: pkg('1.2.3'), after: pkg('1.3.0-rc.1') }));
  assert.ok(!versionOnly('a.json', { before: tauri('1.2.3'), after: tauri('1.2.3') }), 'nothing changed');
  assert.ok(!versionOnly('a.json', { before: tauri('1.2.3'), after: tauri('1.3.0', 'Other') }), 'another field too');
  assert.ok(!versionOnly('a.json', { before: tauri('1'), after: tauri('1').replace('"2" }', '"3" }') }), 'a nested version');
  assert.ok(
    !versionOnly('a.json', { before: tauri('1.2.3'), after: tauri('1.3.0').replace('\n}\n', ',\n  "x": 1\n}\n') }),
    'an added line',
  );
  assert.ok(!versionOnly('a.json', { before: tauri('1.2.3'), after: tauri('1.3.0; rm') }), 'not a version value');
  const duplicate = (first, last) => `{\n  "version": "${first}",\n  "version": "${last}"\n}\n`;
  assert.ok(!versionOnly('a.json', { before: duplicate('1', '2'), after: duplicate('3', '2') }), 'a shadowed duplicate');
  assert.ok(versionOnly('a.json', { before: duplicate('1', '2'), after: duplicate('1', '3') }));
  assert.ok(!versionOnly('a.json', { before: '"1"', after: '"2"' }), 'not an object');
  assert.ok(!versionOnly('a.json', { before: '{\n  "version": "1",\n', after: '{\n  "version": "2",\n' }), 'invalid JSON');
});

test('versionOnly: TOML passes only `version` in [package] or [workspace.package]', () => {
  assert.ok(versionOnly('apps/desktop/Cargo.toml', { before: cargo('1.2.3'), after: cargo('1.3.0') }));
  const workspace = (v) => `[workspace.package]\nversion = "${v}"\n`;
  assert.ok(versionOnly('Cargo.toml', { before: workspace('1'), after: workspace('2') }));
  assert.ok(!versionOnly('Cargo.toml', { before: cargo('1.2.3'), after: cargo('1.3.0', '2024') }), 'another field too');
  const dependency = cargo('1.2.3').replace('serde = { version = "1" }', '[dependencies.serde]\nversion = "1"');
  assert.ok(
    !versionOnly('Cargo.toml', { before: dependency, after: dependency.replace('version = "1"\n', 'version = "2"\n') }),
    'a dependency version',
  );
  const multiline = (v) => `description = """\n[package]\nversion = "${v}"\n"""\n`;
  assert.ok(!versionOnly('Cargo.toml', { before: multiline('1'), after: multiline('2') }), 'a multi-line string');
  assert.ok(!versionOnly('Cargo.lock', { before: cargo('1'), after: cargo('2') }), 'not .json or .toml');
  assert.ok(!versionOnly('version.txt', { before: '1\n', after: '2\n' }));
});

test('isReleasePullRequest: release-please branch, same repository, listed author', () => {
  const pr = {
    headRef: 'release-please--branches--main--components--app',
    author: 'github-actions[bot]',
    headRepo: 'honzapav/app',
    repo: 'honzapav/app',
  };
  const config = parseConfig('{}');
  assert.ok(isReleasePullRequest(pr, config));
  assert.ok(!isReleasePullRequest({ ...pr, headRef: 'feat/bump' }, config), 'another branch');
  assert.ok(!isReleasePullRequest({ ...pr, headRef: 'x-release-please--main' }, config));
  assert.ok(!isReleasePullRequest({ ...pr, author: 'honzapav' }, config), 'an author not listed');
  assert.ok(!isReleasePullRequest({ ...pr, author: 'GitHub-Actions[bot]' }, config), 'exact login');
  assert.ok(!isReleasePullRequest({ ...pr, headRepo: 'someone/app' }, config), 'a fork');
  assert.ok(!isReleasePullRequest({ ...pr, author: undefined }, config));
  const own = parseConfig('{"releasePleaseAuthors": ["honzapav"]}');
  assert.ok(isReleasePullRequest({ ...pr, author: 'honzapav' }, own));
  assert.ok(!isReleasePullRequest(pr, own), 'the list replaces the default');
  assert.ok(!isReleasePullRequest(pr, parseConfig('{"releasePleaseAuthors": []}')), 'an empty list turns it off');
  assert.throws(() => parseConfig('{"releasePleaseAuthors": "honzapav"}'), /releasePleaseAuthors/);
  assert.throws(() => parseConfig('{"releasePleaseAuthors": [""]}'), /releasePleaseAuthors/);
});

test('evaluate: a release pull request passes version-only approval paths, not always-protected ones', () => {
  const files = {
    'apps/desktop/tauri.conf.json': { before: tauri('1.0.0'), after: tauri('1.1.0') },
    '.github/protected-files.json': { before: pkg('1.0.0'), after: pkg('1.1.0') },
    'deploy/app.json': { before: tauri('1.0.0'), after: tauri('1.1.0', 'Other') },
  };
  const changes = parseNameStatus(
    'M\tapps/desktop/tauri.conf.json\nM\t.github/protected-files.json\nM\tdeploy/app.json\nA\tdeploy/new.json',
  );
  const config = parseConfig('{"approval": ["**/tauri.conf.json", "deploy/**"]}');
  const release = evaluate(changes, config, (p) => files[p], null, true);
  assert.deepEqual(release.releaseVersions, ['apps/desktop/tauri.conf.json']);
  assert.deepEqual(
    release.approvable.map((f) => f.path),
    ['.github/protected-files.json', 'deploy/app.json', 'deploy/new.json'],
  );
  const other = evaluate(changes, config, (p) => files[p], null, false);
  assert.deepEqual(other.releaseVersions, []);
  assert.equal(other.approvable.length, 4);
});

// The checker as the workflow runs it, in a repository whose pull request
// branch bumps the version like release-please does.
const CHECKER = fileURLToPath(new URL('./protected-files.mjs', import.meta.url));

async function withRelease(branch, files, env, body) {
  await withPullRequest(async ({ dir, git, commit }) => {
    git('checkout', '-q', 'main');
    commit('app', {
      '.github/protected-files.json':
        '{"approval": ["**/tauri.conf.json", "**/Cargo.toml"], "shrinkOnly": [{"path": "**/package.json", "key": "scripts"}]}\n',
      'apps/desktop/tauri.conf.json': tauri('1.0.0'),
      'apps/desktop/Cargo.toml': cargo('1.0.0'),
      'package.json': pkg('1.0.0'),
      'CHANGELOG.md': '# Changelog\n',
      '.release-please-manifest.json': '{".": "1.0.0"}\n',
    });
    git('checkout', '-q', '-b', branch);
    commit('chore: release 1.1.0', {
      'apps/desktop/tauri.conf.json': tauri('1.1.0'),
      'apps/desktop/Cargo.toml': cargo('1.1.0'),
      'package.json': pkg('1.1.0'),
      'CHANGELOG.md': '# Changelog\n\n## 1.1.0\n',
      '.release-please-manifest.json': '{".": "1.1.0"}\n',
      ...files,
    });
    const result = spawnSync(process.execPath, [CHECKER, 'main'], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HUMAN_APPROVED: '0',
        HEAD_REF: branch,
        PR_AUTHOR: 'github-actions[bot]',
        HEAD_REPO: 'honzapav/app',
        REPO: 'honzapav/app',
        ...env,
      },
    });
    await body(result);
  });
}

const RELEASE_BRANCH = 'release-please--branches--main--components--app';

test('release pull request: only versions in tauri.conf.json, Cargo.toml and package.json pass without the label', () =>
  withRelease(RELEASE_BRANCH, {}, {}, ({ status, stdout }) => {
    assert.equal(status, 0, stdout);
    assert.match(stdout, /::notice file=apps\/desktop\/tauri\.conf\.json::only the version changes/);
    assert.match(stdout, /::notice file=apps\/desktop\/Cargo\.toml::only the version changes/);
  }));

test('release pull request: another field of tauri.conf.json still needs the label', () =>
  withRelease(RELEASE_BRANCH, { 'apps/desktop/tauri.conf.json': tauri('1.1.0', 'Renamed') }, {}, ({ status, stdout }) => {
    assert.equal(status, WAITING_FOR_APPROVAL, stdout);
    assert.match(stdout, /::warning file=apps\/desktop\/tauri\.conf\.json::.*Waiting for human approval/);
    assert.doesNotMatch(stdout, /::(warning|error) file=apps\/desktop\/Cargo\.toml::/);
    assert.doesNotMatch(stdout, /::error /);
  }));

test('release pull request: a version-only change from another branch or author needs the label', async () => {
  for (const [branch, env] of [
    ['feat/bump-version', {}],
    [RELEASE_BRANCH, { PR_AUTHOR: 'honzapav' }],
    [RELEASE_BRANCH, { HEAD_REPO: 'someone/app' }],
    [RELEASE_BRANCH, { PR_AUTHOR: '' }],
  ]) {
    await withRelease(branch, {}, env, ({ status, stdout }) => {
      assert.equal(status, WAITING_FOR_APPROVAL, `${branch} ${JSON.stringify(env)}: ${stdout}`);
      assert.match(stdout, /::warning file=apps\/desktop\/tauri\.conf\.json::/);
    });
  }
});

test('release pull request: the label still approves what the exception does not cover', () =>
  withRelease(
    RELEASE_BRANCH,
    { 'apps/desktop/tauri.conf.json': tauri('1.1.0', 'Renamed') },
    { HUMAN_APPROVED: '1' },
    ({ status, stdout }) => assert.equal(status, 0, stdout),
  ));

// Waiting for a human is not a failure: the job passes, only Human approval is skipped.

test('exitCode: blocked paths fail, unapproved paths only wait, nothing passes', () => {
  assert.equal(exitCode(1, 0), 1);
  assert.equal(exitCode(1, 2), 1, 'a blocked path fails even while others wait');
  assert.equal(exitCode(0, 2), WAITING_FOR_APPROVAL);
  assert.equal(exitCode(0, 0), 0);
});

test('the workflow passes while waiting and an approval carries only from a run whose Human approval step passed', () => {
  const workflow = readFileSync(new URL('../.github/workflows/protected-files.yml', import.meta.url), 'utf8');
  assert.match(workflow, /if \[ "\$code" -eq 3 \]; then\n\s+echo "approval=waiting" >> "\$GITHUB_OUTPUT"/);
  assert.match(workflow, /- name: Human approval\n\s+if: \$\{\{ steps\.check\.outputs\.approval != 'waiting' \}\}/);
  assert.match(workflow, /select\(\.name == "Human approval"\)\]\[0\]\.conclusion == "success"/);
  assert.match(workflow, /actions\/runs\/\$\{verdict#ok \}\/jobs/);
});
