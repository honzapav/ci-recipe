import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  approvalLine,
  WAITING_FOR_APPROVAL,
  exitCode,
  ABSENT,
  DELETED,
  approvalCarries,
  evaluate,
  fingerprint,
  fingerprintAt,
  hasControlChar,
  hasUnsafeSegment,
  isAgentConfig,
  isInstructionFile,
  isReleasePullRequest,
  protectedByGuard,
  protectedForReview,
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

test('globs match every character, line breaks included', () => {
  for (const name of ['a\nb.md', 'a\rb.md', 'a\u2028b.md', 'a\u2029b.md']) {
    assert.ok(globToRegExp('**').test(`docs/${name}`), JSON.stringify(name));
    assert.ok(globToRegExp('docs/**').test(`docs/x/${name}`), JSON.stringify(name));
    assert.ok(globToRegExp('docs/*.md').test(`docs/${name}`), JSON.stringify(name));
    assert.ok(globToRegExp('**/*.md').test(`a\n/${name}`), JSON.stringify(name));
  }
  assert.ok(globToRegExp('docs/a?b.md').test('docs/a\nb.md'));
});

test('all of .github is always protected, adding included, in any letter case', () => {
  const paths = [
    '.github/workflows/new.yml',
    '.github/protected-files.json',
    '.github/actions/setup/action.yml',
    '.github/dependabot.yml',
    '.github/scripts/release.mjs',
    '.github/zizmor.yml',
    '.github/zizmor.yaml',
    '.github/CODEOWNERS',
    '.github',
    '.GitHub/workflows/ci.yml',
    '.GITHUB/Protected-Files.json',
  ];
  for (const status of ['A', 'M', 'D']) {
    const r = run([...paths.map((p) => `${status}\t${p}`), 'M\tsrc/a.ts', 'M\tsrc/.github/a.yml', 'M\tdocs/github/a.md'].join('\n'));
    assert.deepEqual(r.approvable.map((f) => f.path), paths, status);
    assert.equal(r.blocked.length, 0);
  }
});

test('CODEOWNERS is protected where GitHub reads it, nowhere else', () => {
  const r = run(
    [
      'M\t.github/CODEOWNERS',
      'A\tCODEOWNERS',
      'D\tdocs/CODEOWNERS',
      'M\tcodeowners',
      'M\tDocs/CodeOwners',
      'A\tpackages/api/CODEOWNERS',
      'M\tdocs/CODEOWNERS.md',
    ].join('\n'),
  );
  assert.deepEqual(r.approvable.map((f) => f.path), ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS', 'codeowners', 'Docs/CodeOwners']);
  assert.match(r.approvable[0].message, /CODEOWNERS/);
  assert.equal(r.blocked.length, 0);
});

test('scanner configs and the repo rules of the Review are always protected', () => {
  const paths = [
    '.gitleaks.toml',
    '.gitleaksignore',
    '.semgrepignore',
    '.semgrep/rules/a.yml',
    '.semgrep',
    '.semgrep.yml',
    '.semgrep.yaml',
    'zizmor.yml',
    'zizmor.yaml',
    'REVIEW.md',
    'review.md',
    '.Gitleaks.TOML',
    'Zizmor.YAML',
  ];
  const free = ['docs/REVIEW.md', 'packages/api/REVIEW.md', 'src/zizmor.yml', 'src/.semgrep.yml', 'src/.semgrep/a.yml', 'REVIEW.md.bak', '.semgrep.yml.bak'];
  const r = run([...paths, ...free].map((p) => `M\t${p}`).join('\n'));
  assert.deepEqual(r.approvable.map((f) => f.path), paths);
});

const AGENT_CONFIG_KEPT = [
  // settings, at any depth and in any letter case
  '.claude/settings.json',
  '.claude/settings.local.json',
  'apps/web/.claude/settings.json',
  'a/b/c/.claude/settings.local.json',
  '.Claude/Settings.JSON',
  // hooks
  '.claude/hooks/pre-tool.sh',
  '.claude/hooks/lib/deep/util.mjs',
  'packages/api/.claude/hooks/guard.py',
  '.CLAUDE/HOOKS/a.sh',
  '.claude/hooks',
  // agent, skill and command definitions carry tool grants and hooks
  '.claude/agents/reviewer.md',
  'apps/web/.claude/agents/team/qa.md',
  '.claude/Agents/Reviewer.md',
  '.claude/skills/deploy/SKILL.md',
  '.claude/skills/deploy/scripts/run.sh',
  'pkg/.claude/skills/x/SKILL.md',
  '.claude/SKILLS/x/skill.md',
  '.claude/commands/ship.md',
  'pkg/.claude/commands/db/reset.md',
  '.claude/Commands/Ship.md',
  '.claude/agents',
  '.claude/skills',
  '.claude/commands',
  // the rest of .claude/: plugins, scheduled tasks, output styles, anything
  '.claude/plugins/a/plugin.json',
  '.claude/scheduled_tasks.json',
  '.claude/launch.json',
  '.claude/output-styles/terse.md',
  '.claude/notes.md',
  '.claude/settings.json.bak',
  '.claude/settings/a.json',
  '.claude/mysettings.json',
  '.claude/hooks.md',
  'a/b/.claude/workflows/x.js',
  // a .claude symlink or file
  '.claude',
  'pkg/.claude',
  // the exception for instruction text is decided by the last .claude segment
  '.claude/rules',
  'pkg/.claude/rules',
  '.claude/Rules',
  '.claude/rules/.claude/settings.json',
  '.claude/rules/.claude',
  '.claude/rules/x/.claude/hooks/a.sh',
  '.claude/rules/.mcp.json',
  '.claude/rules/a/.mcp.json',
  '.claude/rules/opencode.json',
  '.claude/rules/.sandcastle/Dockerfile',
  '.claude/x/CLAUDE.md',
  '.claude/skills/x/CLAUDE.md',
  '.claude/x/AGENTS.md',
  '.claude/CLAUDE.local.md',
  '.claude/AGENTS.md',
  '.claude/.claude/x.md',
  // MCP
  '.mcp.json',
  'apps/web/.mcp.json',
  '.claude/.mcp.json',
  '.MCP.json',
  // opencode
  'opencode.json',
  'opencode.jsonc',
  'packages/api/opencode.json',
  'OpenCode.json',
  '.opencode/agent/build.md',
  'apps/web/.opencode/plugin/a/b.ts',
  '.OpenCode/command/x.md',
  '.opencode',
  '.opencode/AGENTS.md',
  // skills opencode loads from .agents/skills, with bundled scripts
  '.agents/skills/deploy/SKILL.md',
  '.agents/skills/deploy/scripts/run.sh',
  'apps/web/.agents/skills/x/SKILL.md',
  '.Agents/Skills/x/skill.md',
  '.agents/skills/x/AGENTS.md',
  '.agents/skills/x/CLAUDE.md',
  '.agents/skills',
  'pkg/.agents/skills',
  '.agents',
  'pkg/.agents',
  // sandbox
  '.sandcastle/Dockerfile',
  '.sandcastle/prompts/deep/plan.md',
  'pkg/.sandcastle/main.ts',
  '.Sandcastle/Dockerfile',
  '.sandcastle',
  '.sandcastle/CLAUDE.md',
];

const INSTRUCTIONS_RELEASED = [
  'CLAUDE.md',
  'packages/api/CLAUDE.md',
  'a/b/c/CLAUDE.md',
  'claude.md',
  'CLAUDE.local.md',
  'apps/web/CLAUDE.local.md',
  'claude.LOCAL.md',
  'AGENTS.md',
  'packages/api/AGENTS.md',
  'agents.md',
  '.claude/CLAUDE.md',
  'apps/web/.claude/CLAUDE.md',
  '.Claude/claude.MD',
  '.claude/rules/proposals.md',
  '.claude/rules/api/deep/style.md',
  'apps/web/.claude/rules/a.md',
  '.Claude/Rules/a.md',
  '.claude/rules/hooks/a.md',
  '.claude/rules/skills/a.md',
  '.claude/rules/settings.json',
  '.claude/rules/.claude/rules/a.md',
  '.claude/rules/.claude/CLAUDE.md',
];

const NEVER_AGENT_CONFIG = [
  'docs/CLAUDE.md.bak',
  'src/claude.ts',
  'src/.claudex/a.md',
  'src/x.claude/settings.json',
  'docs/claude/settings.json',
  'docs/claude/hooks/a.sh',
  'src/hooks/use-cart.ts',
  'src/agents/planner.ts',
  'src/skills/a.ts',
  'src/commands/ship.ts',
  'src/rules/a.md',
  'mcp.json',
  'src/.mcp.json.example',
  'opencode.json.bak',
  'src/opencode.ts',
  'src/opencode/a.ts',
  'docs/sandcastle/a.md',
  '.agents/notes.md',
  '.agents/rules/a.md',
  '.agents/skills.md',
  '.agents/skillsx/a.md',
  'agents/skills/a.md',
  'src/.agentsx/skills/a.md',
  'docs/skills/a.md',
  'src/.sandcastles/a.ts',
];

test('agent execution and permission config always needs the label, at any depth and letter case', () => {
  for (const status of ['A', 'M', 'D']) {
    const r = run(AGENT_CONFIG_KEPT.map((p) => `${status}\t${p}`).join('\n'));
    assert.deepEqual(r.approvable.map((f) => f.path), AGENT_CONFIG_KEPT, status);
    assert.equal(r.blocked.length, 0);
  }
  const [finding] = run('M\t.claude/settings.json').approvable;
  assert.match(finding.message, /what an agent may run or reach/);
  for (const path of AGENT_CONFIG_KEPT) {
    assert.ok(isAgentConfig(path), path);
    assert.ok(!isInstructionFile(path), path);
  }
});

test('agent instruction files are not protected by the Guard itself', () => {
  for (const status of ['A', 'M', 'D']) {
    const r = run([...INSTRUCTIONS_RELEASED, ...NEVER_AGENT_CONFIG].map((p) => `${status}\t${p}`).join('\n'));
    assert.deepEqual(r, { blocked: [], approvable: [], generated: [], releaseVersions: [] }, status);
  }
  for (const path of INSTRUCTIONS_RELEASED) assert.ok(isInstructionFile(path), path);
  for (const path of NEVER_AGENT_CONFIG) assert.ok(!isInstructionFile(path), path);
});

test('a repo protects instruction files with its own list', () => {
  const cfg = { approval: ['**/CLAUDE.md', '**/AGENTS.md', '.claude/rules/**'], never: ['CLAUDE.local.md'] };
  const r = run('M\tCLAUDE.md\nA\tpackages/api/AGENTS.md\nM\t.claude/rules/a.md\nM\tCLAUDE.local.md\nM\tdocs/notes.md', cfg);
  assert.deepEqual(r.approvable.map((f) => f.path), ['CLAUDE.md', 'packages/api/AGENTS.md', '.claude/rules/a.md']);
  assert.deepEqual(r.blocked.map((f) => f.path), ['CLAUDE.local.md']);
});

test('a repo list cannot loosen the built-in paths', () => {
  const paths = ['.claude/settings.json', '.claude/hooks/a.sh', '.mcp.json', '.sandcastle/Dockerfile', '.github/workflows/ci.yml', 'REVIEW.md'];
  const r = run(paths.map((p) => `M\t${p}`).join('\n'), {
    generated: ['.claude/**', '.mcp.json', '.sandcastle/**', '.github/**', 'REVIEW.md'],
    shrinkOnly: ['.claude/settings.json'],
    immutable: ['.github/**'],
  });
  assert.deepEqual(r.approvable.map((f) => f.path), paths);
  assert.deepEqual(r.generated, []);
});

// Compatibility characters a case-insensitive file system (APFS) folds onto
// the real name on checkout: long s (U+017F), ligature st (U+FB06), fullwidth.
const FOLDED_ONTO_PROTECTED = [
  '.claude/\u017fettings.json',
  '.mcp.j\u017fon',
  '.sandca\ufb06le/x',
  'apps/web/.claude/\u017fettings.local.json',
  '.claude/\u017fkills/x/SKILL.md',
  '.claude/hook\u017f/a.sh',
  'pkg/.mcp.j\u017fon',
  '.\u017fandcastle/Dockerfile',
  '.github/workflow\u017f/ci.yml',
  '.GitHub/workflow\u017f/ci.yml',
  'CODEOWNER\u017f',
  '.gitleak\u017f.toml',
  '.gitleak\u017fignore',
  '.\u017femgrepignore',
  'opencode.j\u017fon',
  '.opencode/\u017f.md',
  '.agents/\u017fkills/x/SKILL.md',
  '.agent\u017f/skills/x/SKILL.md',
  '.agent\u017f',
  'REVIEW.\uff4dd',
  '.\uff43laude/settings.json',
  '.claude/rule\u017f/.claude/\u017fettings.json',
  '.claude/rule\u017f',
];

test('compatibility characters cannot dodge the built-in paths (NFKC, lower case)', () => {
  for (const status of ['A', 'M', 'D']) {
    const r = run(FOLDED_ONTO_PROTECTED.map((p) => `${status}\t${p}`).join('\n'));
    assert.deepEqual(r.approvable.map((f) => f.path), FOLDED_ONTO_PROTECTED, status);
  }
  const guarded = protectedByGuard(parseConfig(null));
  for (const path of FOLDED_ONTO_PROTECTED) assert.ok(guarded(path), path);
  // Instruction text stays released under the same folding.
  const released = ['.claude/rule\u017f/a.md', 'CLAUDE.\uff4dd', 'AGENT\u017f.md', '.claude/\uff23LAUDE.md'];
  assert.deepEqual(run(released.map((p) => `M\t${p}`).join('\n')), { blocked: [], approvable: [], generated: [], releaseVersions: [] });
  for (const path of released) assert.ok(isInstructionFile(path), path);
});

test('the repo list is compared after NFKC, on paths and patterns', () => {
  const cfg = { approval: ['scripts/deploy.sh', 'conf/\ufb01le.json'], never: ['docs/specs/**'], immutable: ['db/migrations/*.sql'] };
  const r = run('M\tscripts/deploy.\u017fh\nM\tconf/file.json\nM\tdocs/\u017fpecs/a.md\nM\tdb/migrations/1.\u017fql\nM\tScripts/deploy.sh', cfg);
  assert.deepEqual(r.approvable.map((f) => f.path), ['scripts/deploy.\u017fh', 'conf/file.json', 'db/migrations/1.\u017fql']);
  assert.deepEqual(r.blocked.map((f) => f.path), ['docs/\u017fpecs/a.md']);
  const shrink = run('M\tchecks/waiver\u017f.json', { shrinkOnly: ['checks/waivers.json'] }, () => ({ before: '{}', after: '{"a": 1}' }));
  assert.deepEqual(shrink.approvable.map((f) => f.path), ['checks/waiver\u017f.json']);
});

const z = (...changes) => changes.map(([status, path]) => `${status}\0${path}\0`).join('');
const CONTROL_PATHS = [
  'src/a\nb.ts',
  'test/x\n.test.js',
  'src/a\rb.ts',
  'src/a\tb.ts',
  'src/a\u0001b.ts',
  'src/a\u001fb.ts',
  'src/a\u007fb.ts',
  'src/a\u0085b.ts',
  'src/a\u009fb.ts',
  'src/a\u2028b.ts',
  'src/a\u2029b.ts',
  'di\nr/a.ts',
  'di\u2028r/sub/a.ts',
  'a/di\u2029r/a.ts',
  '\n',
];

test('a path with a control or line-separator character always needs the label', () => {
  for (const status of ['A', 'M', 'D']) {
    for (const cfg of [{}, { approval: ['**'] }, { generated: ['**'] }, { immutable: ['**'] }, { shrinkOnly: ['**'] }]) {
      const r = run(z(...CONTROL_PATHS.map((p) => [status, p]), [status, 'src/plain.ts']), cfg, () => ({ before: '{}', after: '{}' }));
      const plain = cfg.approval || (cfg.immutable && status !== 'A') || (cfg.shrinkOnly && status !== 'M') ? ['src/plain.ts'] : [];
      assert.deepEqual(r.approvable.map((f) => f.path), [...CONTROL_PATHS, ...plain], `${status} ${JSON.stringify(cfg)}`);
      const copy = cfg.generated ? ['src/plain.ts'] : [];
      assert.deepEqual(r.blocked.map((f) => f.path), status === 'D' ? copy : []);
      assert.deepEqual(r.generated, status === 'D' ? [] : copy);
    }
  }
  const [finding] = run(z(['A', 'src/a\nb.ts'])).approvable;
  assert.match(finding.message, /control or line-separator character/);
  assert.ok(!finding.message.includes('\n'));
  // `never` still blocks, whatever the label says.
  const never = run(z(['M', 'docs/a\nb.md'], ['A', 'docs/c\nd.md']), { never: ['docs/**'] });
  assert.deepEqual(never.blocked.map((f) => f.path), ['docs/a\nb.md']);
  assert.deepEqual(never.approvable.map((f) => f.path), ['docs/c\nd.md']);
  for (const path of ['src/a b.ts', 'src/é.ts', 'src/a\u00a0b.ts', 'src/\u200bx.ts']) assert.ok(!hasControlChar(path), JSON.stringify(path));
});

// One real segment whose NFKC form would read as several segments or as a dot
// segment: fullwidth solidus U+FF0F, fullwidth backslash U+FF3C, fullwidth
// full stop U+FF0E, one dot leader U+2024, two dot leader U+2025.
const UNSAFE_SEGMENT_PATHS = [
  // would land in the instruction exemption after a whole-path NFKC
  '.claude/rules\uff0fa.md',
  '.claude/x\uff0frules/y.md',
  '.claude/rules\uff0f../settings.json',
  '.claude/rules/\uff0e\uff0e/settings.json',
  '.claude/rules/\u2025/settings.json',
  '.claude/rules/\uff0e/a.md',
  '.claude/rules/\u2024/a.md',
  '.claude/rules/a\uff0fb.md',
  '.claude/rules/a\uff3cb.md',
  '.claude\uff0fCLAUDE.md',
  '.claude/\uff0e\uff0e/CLAUDE.md',
  'x\uff0f.claude/rules/a.md',
  // under .claude/ and .github/
  '.claude/a\uff0fsettings.json',
  '.claude/\uff0e\uff0e/x',
  '.claude\uff0fsettings.json',
  '.github/a\uff0fb.yml',
  '.github/workflows\uff0fci.yml',
  '.github\uff0fworkflows/ci.yml',
  '.github/\uff0e\uff0e/src/a.ts',
  '.agents/skills\uff0fa.md',
  '.agents\uff0fskills/a.md',
  // anywhere
  'src/a\uff0fb.ts',
  'src/a\uff3cb.ts',
  'src/a\\b.ts',
  'src/\uff0e\uff0e/a.ts',
  'src/\uff0e/a.ts',
  '\u2024\u2024/a.ts',
  'CLAUDE\uff0fCLAUDE.md',
  'a\uff0fCLAUDE.md',
];

test('a segment that NFKC turns into a separator or a dot segment always needs the label', () => {
  for (const path of UNSAFE_SEGMENT_PATHS) {
    assert.ok(hasUnsafeSegment(path), JSON.stringify(path));
    assert.ok(!isInstructionFile(path), JSON.stringify(path));
  }
  for (const status of ['A', 'M', 'D']) {
    for (const cfg of [{}, { approval: ['**'] }, { generated: ['**'] }, { immutable: ['**'] }, { shrinkOnly: ['**'] }]) {
      const r = run(z(...UNSAFE_SEGMENT_PATHS.map((p) => [status, p])), cfg, () => ({ before: '{}', after: '{}' }));
      assert.deepEqual(r.approvable.map((f) => f.path), UNSAFE_SEGMENT_PATHS, `${status} ${JSON.stringify(cfg)}`);
      assert.deepEqual([r.blocked, r.generated], [[], []]);
    }
  }
  const [finding] = run(z(['A', '.claude/rules\uff0fa.md'])).approvable;
  assert.match(finding.message, /Unicode normalisation/);
  const guarded = protectedByGuard(parseConfig(null));
  const review = protectedForReview(parseConfig(null));
  for (const path of UNSAFE_SEGMENT_PATHS) assert.ok(guarded(path) && review(path), JSON.stringify(path));
  // Compatibility characters that keep the segments are judged by the rules as before.
  for (const path of ['src/\uff41.ts', 'src/a\uff0eb.ts', 'src/\u2026/a.ts', 'src/...x/a.ts', 'src/a\u2215b.ts', 'src/a\u2044b.ts']) {
    assert.ok(!hasUnsafeSegment(path), JSON.stringify(path));
    assert.ok(!guarded(path), JSON.stringify(path));
  }
  assert.ok(!hasUnsafeSegment('.claude/rules/\uff41.md') && isInstructionFile('.claude/rules/\uff41.md'));
});

test('a one-segment * agrees with the real segments; never keeps its precedence', () => {
  // `docs/*` is one real segment here, whatever its normal form looks like.
  const never = run(z(['M', 'docs/a\uff0fb.md'], ['M', 'docs/\uff0e\uff0e'], ['A', 'docs/c\uff0fd.md'], ['M', 'docs/x/a\uff0fb.md']), { never: ['docs/*'] });
  assert.deepEqual(never.blocked.map((f) => f.path), ['docs/a\uff0fb.md', 'docs/\uff0e\uff0e']);
  assert.deepEqual(never.approvable.map((f) => f.path), ['docs/c\uff0fd.md', 'docs/x/a\uff0fb.md']);
  // A pattern over the normal form matches as well: normalisation only adds matches.
  const deep = run(z(['M', 'docs\uff0fspecs/a.md']), { never: ['docs/specs/*'] });
  assert.deepEqual(deep.blocked.map((f) => f.path), ['docs\uff0fspecs/a.md']);
  const listed = protectedByGuard(parseConfig('{"approval": ["src/*.ts"]}'));
  assert.ok(listed('src/a\uff0fb.ts'));
  assert.ok(listed('src/\uff41.ts'));
  assert.ok(!listed('src/x/a.ts'));
});

test('approval: ["**"] covers every path, line breaks in file and directory names included', () => {
  const paths = ['src/a.ts', 'src/a\nb.ts', 'di\nr/a.ts', 'src/a\u2028b.ts', 'di\u2028r/a.ts', 'a\u2029/b\r/c.ts', 'CLAUDE.md', '.claude/rules/a.md', ...UNSAFE_SEGMENT_PATHS];
  const listed = protectedByGuard(parseConfig('{"approval": ["**"]}'));
  for (const path of paths) assert.ok(listed(path), JSON.stringify(path));
  assert.deepEqual(run(z(...paths.map((p) => ['M', p])), { approval: ['**'] }).approvable.map((f) => f.path), paths);
  // The lists themselves match such a path too, not only the control-character rule.
  for (const glob of ['**', 'src/**', 'src/*.ts', '**/*.ts']) assert.ok(globToRegExp(glob).test('src/a\nb.ts'), glob);
  const never = run(z(['M', 'src/a\u2028b.ts']), { never: ['**'] });
  assert.deepEqual(never.blocked.map((f) => f.path), ['src/a\u2028b.ts']);
});

test('the Review reads in depth every path the Guard protects, and instruction files', () => {
  const always = [
    '.github/workflows/ci.yml',
    '.github/actions/setup/action.yml',
    '.github/protected-files.json',
    '.github/dependabot.yml',
    '.github/CODEOWNERS',
    'CODEOWNERS',
    'docs/CODEOWNERS',
    'REVIEW.md',
    '.gitleaks.toml',
    '.gitleaksignore',
    '.semgrepignore',
    '.semgrep/a.yml',
    '.semgrep.yml',
    '.semgrep.yaml',
    '.github/zizmor.yml',
    'zizmor.yml',
    'zizmor.yaml',
  ];
  const bare = protectedForReview(parseConfig(null));
  const bareGuard = protectedByGuard(parseConfig(null));
  for (const path of [...always, ...AGENT_CONFIG_KEPT, ...FOLDED_ONTO_PROTECTED, ...CONTROL_PATHS, ...UNSAFE_SEGMENT_PATHS]) {
    assert.ok(bare(path), JSON.stringify(path));
    assert.ok(bareGuard(path), JSON.stringify(path));
  }
  // Instruction files: deep for the Review, not protected by the Guard.
  for (const path of INSTRUCTIONS_RELEASED) {
    assert.ok(bare(path), path);
    assert.ok(!bareGuard(path), path);
  }
  for (const path of [...NEVER_AGENT_CONFIG, 'src/a.ts', 'README.md', 'src/tempo-tokens.css']) assert.ok(!bare(path), path);

  const cfg = {
    immutable: ['supabase/migrations/*.sql'],
    never: ['docs/specs/**'],
    approval: ['scripts/ds-drift.mjs', '**/CLAUDE.md'],
    shrinkOnly: ['checks/*-waivers.json', { path: 'pnpm-workspace.yaml', key: 'auditConfig' }],
    generated: ['src/tempo-tokens.css'],
  };
  const listed = protectedForReview(parseConfig(JSON.stringify(cfg)));
  const listedGuard = protectedByGuard(parseConfig(JSON.stringify(cfg)));
  const paths = [
    'supabase/migrations/1.sql',
    'docs/specs/a.md',
    'scripts/ds-drift.mjs',
    'packages/api/CLAUDE.md',
    'checks/a-waivers.json',
    'pnpm-workspace.yaml',
    'src/tempo-tokens.css',
    ...always,
    ...AGENT_CONFIG_KEPT,
  ];
  for (const path of paths) assert.ok(listed(path) && listedGuard(path), path);
  assert.ok(listed('AGENTS.md') && !listedGuard('AGENTS.md'));
  // No path the Guard stops or sends to the generator check is light for the Review.
  const r = run(paths.map((p) => `M\t${p}`).join('\n'), cfg, () => ({ before: '{}', after: '{"a": 1}' }));
  const guarded = [...r.blocked, ...r.approvable].map((f) => f.path).concat(r.generated);
  assert.deepEqual([...guarded].sort(), [...paths].sort());
  for (const path of guarded) assert.ok(listedGuard(path), path);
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

test('approval: agent config belongs to the protected part, instruction files do not', () =>
  withPullRequest(async ({ dir, commit, approved, carries }) => {
    const instructions = commit('instructions', { 'packages/api/CLAUDE.md': 'rule\n', '.claude/rules/a.md': 'rule\n' });
    assert.equal(await carries(approved, instructions), true);
    const added = commit('hook', { 'packages/api/.claude/hooks/a.sh': 'echo a\n' });
    assert.equal(await carries(instructions, added), false);
    assert.deepEqual(
      (await fingerprintAt('main', added, dir)).map(({ path }) => path),
      ['.github/workflows/ci.yml', 'packages/api/.claude/hooks/a.sh'],
    );
    assert.equal(await carries(added, commit('fix', { 'packages/api/CLAUDE.md': 'another rule\n' })), true);
    assert.equal(await carries(added, commit('rewrite', { 'packages/api/.claude/hooks/a.sh': 'echo b\n' })), false);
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
    headRepo: 'Tempo-Ventures/app',
    repo: 'Tempo-Ventures/app',
  };
  const config = parseConfig('{}');
  assert.deepEqual(config.releasePleaseAuthors, ['github-actions[bot]']);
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

test('evaluate: a release pull request passes version-only approval paths, not built-in ones', () => {
  const files = {
    'apps/desktop/tauri.conf.json': { before: tauri('1.0.0'), after: tauri('1.1.0') },
    '.github/protected-files.json': { before: pkg('1.0.0'), after: pkg('1.1.0') },
    '.claude/settings.json': { before: pkg('1.0.0'), after: pkg('1.1.0') },
    'deploy/app.json': { before: tauri('1.0.0'), after: tauri('1.1.0', 'Other') },
  };
  const changes = parseNameStatus(
    'M\tapps/desktop/tauri.conf.json\nM\t.github/protected-files.json\nM\t.claude/settings.json\nM\tdeploy/app.json\nA\tdeploy/new.json',
  );
  const config = parseConfig('{"approval": ["**/tauri.conf.json", "deploy/**", "**/settings.json", ".github/**"]}');
  const release = evaluate(changes, config, (p) => files[p], null, true);
  assert.deepEqual(release.releaseVersions, ['apps/desktop/tauri.conf.json']);
  assert.deepEqual(
    release.approvable.map((f) => f.path),
    ['.github/protected-files.json', '.claude/settings.json', 'deploy/app.json', 'deploy/new.json'],
  );
  const other = evaluate(changes, config, (p) => files[p], null, false);
  assert.deepEqual(other.releaseVersions, []);
  assert.equal(other.approvable.length, 5);
});

test('fingerprint: the release exception does not change the protected part', () => {
  const changes = parseNameStatus('M\tapps/desktop/tauri.conf.json');
  const config = parseConfig('{"approval": ["**/tauri.conf.json"]}');
  const read = () => ({ before: tauri('1.0.0'), after: tauri('1.1.0') });
  const entries = fingerprint(changes, config, read, null, () => 'b', () => 'h');
  assert.deepEqual(entries, [{ path: 'apps/desktop/tauri.conf.json', base: 'b', blob: 'h' }]);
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
        HEAD_REPO: 'Tempo-Ventures/app',
        REPO: 'Tempo-Ventures/app',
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

test('release pull request: a built-in path still needs the label', () =>
  withRelease(RELEASE_BRANCH, { '.github/dependabot.yml': 'version: 2\n' }, {}, ({ status, stdout }) => {
    assert.equal(status, WAITING_FOR_APPROVAL, stdout);
    assert.match(stdout, /::warning file=\.github\/dependabot\.yml::/);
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

test('the workflow passes the pull request identity for the release exception', () => {
  const workflow = readFileSync(new URL('../.github/workflows/protected-files.yml', import.meta.url), 'utf8');
  const job = workflow.slice(workflow.indexOf('\n  protected-files:\n'));
  for (const line of [
    'HEAD_REF: ${{ github.head_ref }}',
    'PR_AUTHOR: ${{ github.event.pull_request.user.login }}',
    'HEAD_REPO: ${{ github.event.pull_request.head.repo.full_name }}',
    'REPO: ${{ github.repository }}',
  ]) {
    assert.ok(job.includes(line), line);
  }
});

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

test('approvalLine: a path with a line break cannot start a workflow command', () => {
  const line = approvalLine(false, 'the protected part changed: a\n::set-output name=approval::kept\nb');
  assert.equal(line.split('\n').length, 1);
  assert.doesNotMatch(line, /\n::/);
  assert.match(approvalLine(true, 'same'), /^Approval kept: same\.$/);
});
