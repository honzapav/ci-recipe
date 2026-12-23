// Protected files: fails a pull request that changes files nobody edits by hand.
//
// The code lives in the recipe repo and is embedded into
// .github/workflows/protected-files.yml (scripts/embed-checker.mjs), so a pull
// request in an app repo cannot change the check it is judged by. The list of
// protected paths lives in the app repo at .github/protected-files.json and is
// read from the BASE branch, so a pull request cannot loosen it either.
//
// Rules per glob list in .github/protected-files.json:
//   immutable   file already on the base is never modified, deleted or renamed;
//               adding a new one is fine (migrations). Label approves.
//   never       file already on the base is never modified, deleted or renamed
//               in a pull request. Label does not help.
//   approval    any change, including adding a file, needs the label.
//   shrinkOnly  JSON or YAML file may only lose entries (waivers); anything else
//               needs the label. An entry is a glob (the whole document) or
//               { "path": <glob>, "key": <top-level key> }: only that key may
//               only lose entries and the rest of the file changes freely.
//               Files ending in .yaml or .yml are parsed as YAML (yaml package,
//               installed by the workflow) with merge keys resolved; comments,
//               blank lines, anchors and layout therefore cannot hide a new
//               entry, and a duplicate key counts as a change. With a key, a
//               top-level merge key (<<) or alias on either side, or a document
//               that is not a mapping, counts as a change. Only a modification
//               (git status M) can pass; a type change (T, e.g. file to
//               symlink) always needs the label.
//   generated   a copy produced by a generator: deleting or renaming is blocked;
//               adding or modifying passes only when the generator check
//               command (workflow input) succeeds.
// Always under `approval`, whatever the repo lists (safeguards only), in any
// letter case: all of .github/, CODEOWNERS where GitHub reads it, REVIEW.md in
// the root and the scanner configs (ALWAYS_APPROVAL), and what decides what an
// agent may run or reach, at any depth: all of .claude/ except instruction
// text (isClaudeConfig), .mcp.json, opencode.json(c), .opencode, .agents/skills
// and .sandcastle
// (AGENT_CONFIG_FILES). A path with a control or line-separator character, or
// with a segment that NFKC turns into a separator or a dot segment
// (hasUnsafeSegment), always needs the label too.
// Agent instruction text (CLAUDE.md, CLAUDE.local.md, AGENTS.md, the contents
// of .claude/rules/ and CLAUDE.md directly inside .claude/) is not built in;
// the Review check watches it. A repo that wants it protected lists it under
// `approval`.
//
// Release pull requests of release-please: a pull request from a head branch
// `release-please--*` in the same repository, opened by one of the logins in
// `releasePleaseAuthors` (default: github-actions[bot]), passes a path the repo
// lists under `approval` without the label when the file only changes its
// version: one line, the top-level "version" of a JSON file or `version` under
// [package] or [workspace.package] of a TOML file (versionOnly). Any other
// change of such a path, and every built-in path, still needs the label.
//
// Matching: paths are split on `/` first and each segment is normalised, so
// normalisation never changes which segments a path has. Paths and patterns
// are compared after Unicode NFKC, the built-in
// paths also in lower case, because a case-insensitive file system (APFS) checks
// `.claude/\u017fettings.json` out as `.claude/settings.json`. `*` and `**`
// match every character, line breaks included.
//
// A human approves with the pull request label `human-approved`
// (HUMAN_APPROVED=1). The approval is bound to the protected part of the
// change: after a push it holds only while the protected fingerprint is the
// same (fingerprint, approvalCarries); a reopen revokes it.
//
// Paths come from `git diff -z`: without it git quotes a path with non-ASCII or
// special characters ("\303\251.yml") and such a path would match no rule.
//
//   node protected-files.mjs <base-ref>
//   env: HUMAN_APPROVED=1|0, GENERATED_CHECK=<shell command>,
//        HEAD_REF, PR_AUTHOR, HEAD_REPO, REPO (the release pull request exception)
// Exit: 0 pass, 1 findings, 2 setup error, 3 only the human approval is missing
// (WAITING_FOR_APPROVAL: the job passes and its Human approval step is skipped). Only dependency: the yaml package,
// loaded when a YAML file under shrinkOnly changes.
//
//   node protected-files.mjs --approval-carries <base-ref> <before-sha> <head-sha>
// Exit: 0 the approval given on <before-sha> holds on <head-sha>, 1 it does not
// (the fingerprint differs or cannot be compared).
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const APPROVAL_LABEL = 'human-approved';
// Exit code of a pull request that only waits for a human: nothing blocked, the
// label is missing. Not a failure of the change, so the job passes (see the workflow).
export const WAITING_FOR_APPROVAL = 3;
/** Content marker of a protected path that the commit does not have. */
export const DELETED = 'deleted';
/** Content marker of a protected path that the merge base does not have. */
export const ABSENT = 'absent';
export const CONFIG_PATH = '.github/protected-files.json';
/**
 * Paths under `approval` in every repo, compared in any letter case: all of
 * .github/ (workflows, actions, scripts they call, Dependabot, the list of
 * protected paths), CODEOWNERS where GitHub reads it, the repo's rules for
 * the Review check and the scanner configs. A bare directory name covers the
 * path replaced by a symlink or a file.
 */
export const ALWAYS_APPROVAL = Object.freeze([
  '.github',
  '.github/**',
  'CODEOWNERS',
  'docs/CODEOWNERS',
  'REVIEW.md',
  '.gitleaks.toml',
  '.gitleaksignore',
  '.semgrepignore',
  '.semgrep',
  '.semgrep/**',
  '.semgrep.yml',
  '.semgrep.yaml',
  'zizmor.yml',
  'zizmor.yaml',
]);
/**
 * Files that decide what an agent may run or reach, at any depth and in any
 * letter case, next to .claude/ (isClaudeConfig): .mcp.json and opencode
 * config connect servers and tools; opencode loads project skills with their
 * bundled scripts from .agents/skills; .sandcastle is the agent's sandbox. A
 * bare directory name covers the path replaced by a symlink or a file.
 */
export const AGENT_CONFIG_FILES = Object.freeze([
  '**/.mcp.json',
  '**/opencode.json',
  '**/opencode.jsonc',
  '**/.opencode',
  '**/.opencode/**',
  '**/.agents',
  '**/.agents/skills',
  '**/.agents/skills/**',
  '**/.sandcastle',
  '**/.sandcastle/**',
]);
/** Agent instruction files by name, at any depth and in any letter case. */
export const INSTRUCTION_FILES = Object.freeze(['**/CLAUDE.md', '**/CLAUDE.local.md', '**/AGENTS.md']);

/** Unicode NFKC of a pattern. */
const nfkc = (text) => text.normalize('NFKC');
/**
 * Unicode NFKC of a path, segment by segment: how every path is compared. The
 * path is split on `/` before normalising; hasUnsafeSegment catches a segment
 * whose normal form would add a separator.
 */
const nfkcPath = (path) => path.split('/').map(nfkc).join('/');
/** NFKC and lower case: how the built-in paths and their patterns are compared. */
const fold = (text) => nfkcPath(text).toLowerCase();
const UNSAFE_SEGMENT = /[/\\]|^\.\.?$/;
/**
 * True for a path with a segment whose NFKC form contains `/` or `\` or is
 * `.` or `..` (U+FF0F fullwidth solidus, U+FF3C fullwidth backslash, U+FF0E
 * fullwidth full stop, U+2024 one dot leader and the like). After
 * normalisation such a path would have other segments than it really has, so
 * no rule can place it. Such a change always needs the label.
 */
export const hasUnsafeSegment = (path) => path.split('/').some((segment) => UNSAFE_SEGMENT.test(nfkc(segment)));
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/**
 * True for a path with a control or line-separator character (U+0000-U+001F,
 * U+007F-U+009F, U+2028, U+2029). Such a change always needs the label.
 */
export const hasControlChar = (path) => CONTROL.test(path);

const anyCase = (globs) => {
  const res = globs.map((glob) => globToRegExp(fold(glob)));
  return (folded) => res.some((re) => re.test(folded));
};
const alwaysListed = anyCase(ALWAYS_APPROVAL);
const agentListed = anyCase(AGENT_CONFIG_FILES);
const instructionNamed = anyCase(INSTRUCTION_FILES);

/**
 * Where a folded path lies under its last `.claude` segment: null outside
 * .claude, otherwise whether it is instruction text (the contents of
 * .claude/rules/ or CLAUDE.md directly inside .claude/). The last segment
 * decides, so .claude/rules/.claude/settings.json is not instruction text.
 */
function underClaude(folded) {
  const parts = folded.split('/');
  const i = parts.lastIndexOf('.claude');
  if (i < 0) return null;
  const rest = parts.slice(i + 1);
  const rule = rest[0] === 'rules' && rest.length > 1;
  return { instruction: rule || rest.join('/') === 'claude.md' };
}

/**
 * True for a path in or at .claude/ at any depth that is not instruction
 * text: settings, hooks, agents, skills, commands, plugins, anything else,
 * .claude and .claude/rules themselves as a file or symlink.
 */
export const isClaudeConfig = (path) => underClaude(fold(path))?.instruction === false;
/** True for agent config: isClaudeConfig or a path of AGENT_CONFIG_FILES. */
export const isAgentConfig = (path) => isClaudeConfig(path) || agentListed(fold(path));
/** True for a path of ALWAYS_APPROVAL. */
export const isAlwaysApproval = (path) => alwaysListed(fold(path));
/** True for a path the Guard protects in every repo, whatever its list says. */
export const isBuiltIn = (path) =>
  hasControlChar(path) || hasUnsafeSegment(path) || isAgentConfig(path) || isAlwaysApproval(path);
/**
 * True for agent instruction text the Guard does not protect by itself:
 * INSTRUCTION_FILES and the instruction text under .claude/, outside the
 * built-in paths (.claude/x/CLAUDE.md or .sandcastle/CLAUDE.md are built in).
 */
export const isInstructionFile = (path) => {
  const folded = fold(path);
  return (instructionNamed(folded) || underClaude(folded)?.instruction === true) && !isBuiltIn(path);
};
const KEYS = ['immutable', 'never', 'approval', 'shrinkOnly', 'generated'];
/** Head branch prefix of release-please pull requests. */
export const RELEASE_BRANCH_PREFIX = 'release-please--';
/** Logins that open release-please pull requests unless the config lists its own. */
export const DEFAULT_RELEASE_AUTHORS = Object.freeze(['github-actions[bot]']);
const RELEASE_AUTHORS_KEY = 'releasePleaseAuthors';

/**
 * Glob to RegExp: `**` any depth, `*` within one segment, `?` one char. The
 * dotAll flag makes `**` match every character, a line break included.
 */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^$()|[\]\\{}]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`, 's');
}

/**
 * Predicate of a path for a glob list of the repo: NFKC on both sides (the
 * path segment by segment), case kept. The path as git gives it is tried too,
 * so normalisation only ever adds matches.
 */
const matcher = (globs) => {
  const res = globs.map((glob) => globToRegExp(nfkc(glob)));
  return (path) => {
    const normal = nfkcPath(path);
    return res.some((re) => re.test(normal) || re.test(path));
  };
};

/**
 * Paths the Guard protects under `config` (from parseConfig): the built-in
 * paths and the repo's immutable, never, approval, generated and shrinkOnly
 * paths. Returns a predicate of a path.
 */
export function protectedByGuard(config) {
  const listed = matcher([
    ...config.immutable,
    ...config.never,
    ...config.approval,
    ...config.generated,
    ...config.shrinkOnly.map((entry) => entry.path),
  ]);
  return (path) => isBuiltIn(path) || listed(path);
}

/**
 * Paths the Review check reads in depth: everything the Guard protects under
 * `config` and agent instruction files, which only the Review watches.
 * Returns a predicate of a path. The Review check has no list of its own, so
 * a path the Guard protects cannot be missing here.
 */
export function protectedForReview(config) {
  const guarded = protectedByGuard(config);
  return (path) => guarded(path) || isInstructionFile(path);
}

/** True for paths parsed as YAML under shrinkOnly. */
export const isYamlPath = (path) => /\.ya?ml$/i.test(path);

/** Validates the parsed config; returns it normalised or throws. */
export function parseConfig(text) {
  if (text === null || text === undefined || text.trim() === '') return normalise({});
  const raw = JSON.parse(text);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${CONFIG_PATH} must be a JSON object`);
  }
  for (const key of Object.keys(raw)) {
    if (!KEYS.includes(key) && key !== RELEASE_AUTHORS_KEY && !key.startsWith('$')) {
      throw new Error(`${CONFIG_PATH}: unknown key "${key}" (allowed: ${[...KEYS, RELEASE_AUTHORS_KEY].join(', ')})`);
    }
  }
  return normalise(raw);
}

function normalise(raw) {
  const out = {};
  for (const key of KEYS) {
    const value = raw[key] ?? [];
    if (key === 'shrinkOnly') {
      if (!Array.isArray(value)) {
        throw new Error(`${CONFIG_PATH}: "shrinkOnly" must be an array`);
      }
      out.shrinkOnly = value.map(shrinkEntry);
      continue;
    }
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
      throw new Error(`${CONFIG_PATH}: "${key}" must be an array of glob strings`);
    }
    out[key] = value;
  }
  const authors = raw[RELEASE_AUTHORS_KEY] ?? DEFAULT_RELEASE_AUTHORS;
  if (!Array.isArray(authors) || authors.some((v) => typeof v !== 'string' || v.trim() === '')) {
    throw new Error(`${CONFIG_PATH}: "${RELEASE_AUTHORS_KEY}" must be an array of GitHub logins`);
  }
  out[RELEASE_AUTHORS_KEY] = [...authors];
  return out;
}

/** shrinkOnly entry: a glob string or { path, key }; returns { path, key|null }. */
function shrinkEntry(entry) {
  if (typeof entry === 'string') return { path: entry, key: null };
  const ok =
    typeof entry === 'object' &&
    entry !== null &&
    !Array.isArray(entry) &&
    typeof entry.path === 'string' &&
    typeof entry.key === 'string' &&
    entry.key !== '' &&
    Object.keys(entry).every((k) => k === 'path' || k === 'key');
  if (!ok) {
    throw new Error(
      `${CONFIG_PATH}: a "shrinkOnly" entry is a glob string or {"path": <glob>, "key": <top-level key>}`,
    );
  }
  return { path: entry.path, key: entry.key };
}

/**
 * `git diff --name-status --no-renames` output to { status, path }. With -z
 * (what main runs) fields are NUL-separated: status, path, status, path, ...
 * Without NULs the text is read as tab-separated lines (tests).
 */
export function parseNameStatus(text) {
  if (text.includes('\0')) {
    const fields = text.split('\0');
    if (fields.at(-1) === '') fields.pop();
    const changes = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
      changes.push({ status: fields[i].slice(0, 1), path: fields[i + 1] });
    }
    return changes;
  }
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [status = '', path = ''] = line.split('\t');
      return { status: status.slice(0, 1), path };
    });
}

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** True when `after` arises from `before` only by removing keys or array items. */
export function onlyRemoves(before, after) {
  if (Array.isArray(before) && Array.isArray(after)) {
    const left = [...before];
    return after.every((item) => {
      const index = left.findIndex((candidate) => same(candidate, item));
      if (index === -1) return false;
      left.splice(index, 1);
      return true;
    });
  }
  if (isObject(before) && isObject(after)) {
    return Object.entries(after).every(
      ([key, value]) => Object.hasOwn(before, key) && onlyRemoves(before[key], value),
    );
  }
  return same(before, after);
}

/**
 * YAML helpers from the yaml package module: `parse` resolves merge keys
 * (`<<: *anchor`), `indirect` tells whether the top-level mapping uses a merge
 * key or an alias (or the document itself is an alias), which a key-scoped
 * rule does not accept. Both throw on invalid YAML or a duplicate key.
 */
export function yamlApi(mod) {
  const document = (text, options) => {
    const doc = mod.parseDocument(text, options);
    if (doc.errors.length > 0) throw doc.errors[0];
    return doc;
  };
  return {
    parse: (text) => document(text, { merge: true }).toJS(),
    indirect: (text) => {
      const root = document(text).contents;
      if (mod.isAlias(root)) return true;
      if (!mod.isMap(root)) return false;
      return root.items.some(
        (pair) =>
          mod.isAlias(pair.key) ||
          mod.isAlias(pair.value) ||
          (mod.isScalar(pair.key) && pair.key.value === '<<'),
      );
    },
  };
}

/**
 * True when the shrinkOnly file only lost entries: the whole document, or only
 * the top-level `key` when the entry names one (the rest may change). JSON
 * unless the path ends in .yaml/.yml, which `yaml` (from yamlApi) reads.
 * Anything that does not parse counts as a change; with a key, so does a
 * document that is not a mapping or a YAML document with a top-level merge
 * key or alias.
 */
export function shrinksOnly(path, key, { before, after }, yaml) {
  try {
    let parse = (text) => JSON.parse(text);
    if (isYamlPath(path)) {
      if (!yaml) throw new Error('no YAML parser');
      if (key !== null && (yaml.indirect(before) || yaml.indirect(after))) return false;
      parse = yaml.parse;
    }
    const docs = [parse(before), parse(after)];
    if (key === null) return onlyRemoves(docs[0], docs[1]);
    if (!docs.every(isObject)) return false;
    return onlyRemoves(docs[0][key] ?? {}, docs[1][key] ?? {});
  } catch {
    return false;
  }
}

/**
 * True when the pull request is a release pull request of release-please: the
 * head branch starts with `release-please--`, the head is in the same
 * repository (not a fork) and the author is one of the logins in
 * `releasePleaseAuthors` (exact match). Any missing value means it is not.
 */
export function isReleasePullRequest({ headRef, author, headRepo, repo }, config) {
  const given = (v) => typeof v === 'string' && v !== '';
  if (![headRef, author, headRepo, repo].every(given)) return false;
  return headRef.startsWith(RELEASE_BRANCH_PREFIX) && headRepo === repo && config[RELEASE_AUTHORS_KEY].includes(author);
}

const VERSION_VALUE = '[0-9A-Za-z.+-]+';
const JSON_VERSION_LINE = new RegExp(`^(\\s*"version"\\s*:\\s*")(${VERSION_VALUE})("\\s*,?\\s*)$`);
const TOML_VERSION_LINE = new RegExp(`^(\\s*version\\s*=\\s*")(${VERSION_VALUE})("\\s*)$`);
const TOML_VERSION_TABLES = ['[package]', '[workspace.package]'];
const TOML_MULTILINE_STRING = /"""|'''/;

/**
 * { index, value } when `before` and `after` differ in exactly one line and on
 * that line only the value matched by group 2 of `re` changed; null otherwise.
 */
function changedValue(re, before, after) {
  const [a, b] = [before.split('\n'), after.split('\n')];
  if (a.length !== b.length) return null;
  const changed = a.flatMap((line, i) => (line === b[i] ? [] : [i]));
  if (changed.length !== 1) return null;
  const [x, y] = [re.exec(a[changed[0]]), re.exec(b[changed[0]])];
  if (x === null || y === null || x[1] !== y[1] || x[3] !== y[3] || x[2] === y[2]) return null;
  return { index: changed[0], value: y[2] };
}

/**
 * True when the file changes only its version: exactly one line differs and on
 * it only the version value. JSON (.json): the line sets the top-level
 * "version" string and the parsed documents are equal apart from it. TOML
 * (.toml, e.g. Cargo.toml): the line is `version = "..."` in the [package] or
 * [workspace.package] table; a file with a multi-line string does not pass.
 * Any other file type, or anything that does not parse, is not version-only.
 */
export function versionOnly(path, { before, after }) {
  try {
    if (/\.json$/i.test(path)) {
      const change = changedValue(JSON_VERSION_LINE, before, after);
      if (change === null) return false;
      const [x, y] = [JSON.parse(before), JSON.parse(after)];
      if (!isObject(x) || !isObject(y)) return false;
      const { version: was, ...restBefore } = x;
      const { version: now, ...restAfter } = y;
      return typeof was === 'string' && now === change.value && was !== now && same(restBefore, restAfter);
    }
    if (/\.toml$/i.test(path)) {
      if (TOML_MULTILINE_STRING.test(before) || TOML_MULTILINE_STRING.test(after)) return false;
      const change = changedValue(TOML_VERSION_LINE, before, after);
      if (change === null) return false;
      const table = before
        .split('\n')
        .slice(0, change.index)
        .findLast((line) => /^\s*\[/.test(line));
      return table !== undefined && TOML_VERSION_TABLES.includes(table.replace(/#.*$/, '').trim());
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Pure rules. `changes` from parseNameStatus, `config` from parseConfig.
 * `read(path)` returns { before, after } file contents (shrinkOnly only).
 * `yaml` is yamlApi(yaml module) (shrinkOnly .yaml/.yml only).
 * `release` is true for a release pull request (isReleasePullRequest): a
 * modified path the repo lists under `approval` that is not built in and
 * changes only its version (versionOnly) then passes without the label; `read`
 * is called for it.
 * Returns { blocked, approvable, generated, releaseVersions }: `blocked` fails
 * always, `approvable` fails without the label, `generated` lists paths the
 * caller must verify with the generator check, `releaseVersions` the paths
 * that passed as version-only changes of a release pull request.
 */
export function evaluate(changes, config, read, yaml, release = false) {
  const is = Object.fromEntries(
    KEYS.filter((key) => key !== 'shrinkOnly').map((key) => [key, matcher(config[key])]),
  );
  const shrinkRules = config.shrinkOnly.map(({ path, key }) => ({ is: matcher([path]), key }));
  const blocked = [];
  const approvable = [];
  const generated = [];
  const releaseVersions = [];
  for (const { status, path } of changes) {
    const onBase = status !== 'A';
    if (is.never(path) && onBase) {
      blocked.push({
        path,
        message: `${path} (${status}): this file is never edited in a pull request. Revert the change; if the file is wrong, say so in the issue and leave it to the maintainer.`,
      });
      continue;
    }
    if (hasControlChar(path)) {
      approvable.push({
        path,
        message: `${JSON.stringify(path)} (${status}): a path with a control or line-separator character is changed only with a human's decision. Revert the change and use a plain file name.`,
      });
      continue;
    }
    if (hasUnsafeSegment(path)) {
      approvable.push({
        path,
        message: `${JSON.stringify(path)} (${status}): a path with a segment that Unicode normalisation turns into a separator or a dot segment is changed only with a human's decision. Revert the change and use a plain file name.`,
      });
      continue;
    }
    if (isAgentConfig(path)) {
      approvable.push({
        path,
        message: `${path} (${status}): .claude/ outside instruction text (settings, hooks, agent, skill and command definitions and the rest), MCP and opencode config, .agents/skills and the sandbox decide what an agent may run or reach and are changed only with a human's decision. Revert the change and describe what is needed in the issue.`,
      });
      continue;
    }
    if (isAlwaysApproval(path) || is.approval(path)) {
      if (release && status === 'M' && !isAlwaysApproval(path)) {
        let ok = false;
        try {
          ok = versionOnly(path, read(path));
        } catch {
          ok = false;
        }
        if (ok) {
          releaseVersions.push(path);
          continue;
        }
      }
      approvable.push({
        path,
        message: `${path} (${status}): .github/ (CI workflows, the protected-files list), CODEOWNERS, REVIEW.md, scanner configs and the paths this repo lists under "approval" are changed only with a human's decision. Revert the change and describe what is needed in the issue.`,
      });
      continue;
    }
    if (is.generated(path)) {
      if (status === 'D') {
        blocked.push({
          path,
          message: `${path} (${status}): a generated copy stays in place. Revert the deletion; regenerate it instead.`,
        });
      } else {
        generated.push(path);
      }
      continue;
    }
    if (is.immutable(path) && onBase) {
      approvable.push({
        path,
        message: `${path} (${status}): a file already on the base is never edited, renamed or deleted (a migration is append-only). Revert it and add a new file instead. Only a migration that never reached production may change, and a human decides that.`,
      });
      continue;
    }
    const rules = shrinkRules.filter((rule) => rule.is(path));
    if (rules.length > 0) {
      let ok = false;
      if (status === 'M') {
        try {
          const contents = read(path);
          ok = rules.every(({ key }) => shrinksOnly(path, key, contents, yaml));
        } catch {
          ok = false;
        }
      }
      if (!ok) {
        approvable.push({
          path,
          message: `${path} (${status}): entries here may only be removed without a human. Adding or changing one is a human's decision: revert it and fix the finding instead.`,
        });
      }
    }
  }
  return { blocked, approvable, generated, releaseVersions };
}

/**
 * Protected fingerprint of one commit of a pull request: the paths whose change
 * needs the label (`approvable` of evaluate, so the same rules as the check),
 * sorted, each with its content on both sides of the change: at the merge
 * base and at that commit. The base side is part of it because a pull request
 * that keeps its version of a file the base branch changed meanwhile now
 * reverts that change, with the same content at the commit. `changes`,
 * `config`, `read` and `yaml` as in evaluate, for the diff between the merge
 * base and the commit. `baseBlobOf(path)` and `blobOf(path)` return what
 * identifies the content at the merge base and at the commit (blob SHA), or
 * null when the path is not there; they throw when it cannot be determined.
 */
export function fingerprint(changes, config, read, yaml, baseBlobOf, blobOf) {
  const { approvable } = evaluate(changes, config, read, yaml);
  return [...new Set(approvable.map(({ path }) => path))]
    .sort()
    .map((path) => ({ path, base: baseBlobOf(path) ?? ABSENT, blob: blobOf(path) ?? DELETED }));
}

/**
 * True when both fingerprints are known and equal: the same protected paths
 * with the same content at the merge base and at the commit. A caller that could not read one reliably (truncated
 * file list, unreadable config, missing commit) passes null for it.
 */
export function sameFingerprint(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  const complete = (entries) =>
    entries.every(({ path, base, blob }) => [path, base, blob].every((v) => typeof v === 'string' && v !== ''));
  if (!complete(a) || !complete(b)) return false;
  const key = (entries) => JSON.stringify(entries.map(({ path, base, blob }) => [path, base, blob]));
  return key(a) === key(b);
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

const needsYaml = (changes, config) =>
  changes.some(
    ({ path }) => isYamlPath(path) && config.shrinkOnly.some((rule) => matcher([rule.path])(path)),
  );

/**
 * Protected fingerprint of `commit` from git objects: its diff against the
 * merge base with `base`, the config from `base`. Content is the mode and
 * blob SHA of the path at the merge base and at the commit. Throws when anything cannot be read: the
 * commit is not in the repository, there is no merge base, the config on the
 * base is invalid, the yaml package is needed and missing.
 */
export async function fingerprintAt(base, commit, cwd) {
  const run = (args) => git(args, cwd);
  if (!/^[0-9a-f]{40,64}$/.test(commit)) throw new Error(`${commit} is not a commit SHA`);
  run(['cat-file', '-e', `${commit}^{commit}`]);
  const mergeBase = run(['merge-base', base, commit]).trim();
  if (!/^[0-9a-f]{40,64}$/.test(mergeBase)) throw new Error(`no merge base of ${base} and ${commit}`);
  const blobAt = (rev) => (path) => {
    const entry = run(['ls-tree', '-z', '--full-tree', rev, '--', path])
      .split('\0')
      .find((line) => line.slice(line.indexOf('\t') + 1) === path);
    if (!entry) return null;
    const [mode, , sha] = entry.slice(0, entry.indexOf('\t')).split(' ');
    if (!/^[0-7]{6}$/.test(mode) || !/^[0-9a-f]{40,64}$/.test(sha)) throw new Error(`unexpected tree entry of ${path}`);
    return `${mode} ${sha}`;
  };
  const changes = parseNameStatus(run(['diff', '--name-status', '--no-renames', '-z', mergeBase, commit]));
  const onBase = run(['ls-tree', '-z', '--full-tree', base, '--', CONFIG_PATH]) !== '';
  const config = parseConfig(onBase ? run(['show', `${base}:${CONFIG_PATH}`]) : null);
  const yaml = needsYaml(changes, config) ? yamlApi(await import('yaml')) : null;
  return fingerprint(
    changes,
    config,
    (path) => ({
      before: run(['show', `${mergeBase}:${path}`]),
      after: run(['show', `${commit}:${path}`]),
    }),
    yaml,
    blobAt(mergeBase),
    blobAt(commit),
  );
}

/**
 * Whether the approval given on `before` holds on `head`: both are commits of
 * the pull request against `base` and their protected fingerprints are equal
 * (the same paths, the same content at each merge base and at each commit).
 * Anything that prevents the comparison means it does not hold.
 * Returns { carries, reason }.
 */
export async function approvalCarries(base, before, head, cwd) {
  let fingerprints;
  try {
    fingerprints = [await fingerprintAt(base, before, cwd), await fingerprintAt(base, head, cwd)];
  } catch (error) {
    const detail = String(error.message).split('\n')[0];
    return { carries: false, reason: `the protected part of ${before} and ${head} cannot be compared (${detail})` };
  }
  const [was, is] = fingerprints;
  if (sameFingerprint(was, is)) {
    const paths = is.map(({ path }) => path).join(', ') || 'no protected path';
    return { carries: true, reason: `the protected part is the same on ${before} and ${head} (${paths})` };
  }
  const blobs = (entries) => new Map(entries.map(({ path, base, blob }) => [path, `${base} -> ${blob}`]));
  const [old, now] = [blobs(was), blobs(is)];
  const differing = [...new Set([...old.keys(), ...now.keys()])].filter((path) => old.get(path) !== now.get(path));
  return { carries: false, reason: `the protected part changed: ${differing.sort().join(', ')}` };
}

/** Loads the yaml package when a changed path needs it; null otherwise. */
async function loadYaml(changes, config) {
  if (!needsYaml(changes, config)) return null;
  try {
    return yamlApi(await import('yaml'));
  } catch {
    console.error('::error::Protected files: a YAML file under shrinkOnly changed, but the yaml package is not installed.');
    process.exit(2);
  }
}

/** Workflow command text: a path or message cannot start a new command. */
const commandData = (text) => String(text).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const commandProp = (text) => commandData(text).replace(/:/g, '%3A').replace(/,/g, '%2C');

/** Exit code of the check: blocked paths fail, unapproved paths only wait for a human. */
export function exitCode(blocked, waiting, base = 'the base') {
  if (blocked > 0) return 1;
  if (waiting > 0) {
    console.log(`Protected files: nothing blocked against ${base}, waiting for human approval (label ${APPROVAL_LABEL}).`);
    return WAITING_FOR_APPROVAL;
  }
  console.log(`Protected files: nothing blocked against ${base}.`);
  return 0;
}

async function main() {
  const base = process.argv[2];
  if (!base) {
    console.error('usage: protected-files.mjs <base-ref>');
    process.exit(2);
  }
  const approved = process.env.HUMAN_APPROVED === '1';
  const generatedCheck = (process.env.GENERATED_CHECK ?? '').trim();

  let mergeBase;
  let diff;
  try {
    mergeBase = git(['merge-base', base, 'HEAD']).trim();
    diff = git(['diff', '--name-status', '--no-renames', '-z', `${mergeBase}`, 'HEAD']);
  } catch {
    console.error(`::error::Protected files: git could not diff against ${base} (fetch-depth: 0?).`);
    process.exit(2);
  }

  let configText = null;
  try {
    configText = git(['show', `${base}:${CONFIG_PATH}`]);
  } catch {
    console.log(`::notice::${CONFIG_PATH} is not on the base branch; only the always-protected paths apply.`);
  }
  let config;
  try {
    config = parseConfig(configText);
  } catch (error) {
    console.error(`::error file=${CONFIG_PATH}::invalid on the base branch: ${commandData(error.message)}`);
    process.exit(2);
  }

  const changes = parseNameStatus(diff);
  const yaml = await loadYaml(changes, config);
  const pullRequest = {
    headRef: process.env.HEAD_REF,
    author: process.env.PR_AUTHOR,
    headRepo: process.env.HEAD_REPO,
    repo: process.env.REPO,
  };
  const release = isReleasePullRequest(pullRequest, config);
  if (release) {
    console.log(
      `Release pull request of release-please (${commandData(pullRequest.headRef)} by ${commandData(pullRequest.author)}): a path listed under "approval" that changes only its version passes without the label.`,
    );
  }
  const { blocked, approvable, generated, releaseVersions } = evaluate(
    changes,
    config,
    (path) => ({
      before: git(['show', `${mergeBase}:${path}`]),
      after: git(['show', `HEAD:${path}`]),
    }),
    yaml,
    release,
  );
  for (const path of releaseVersions) {
    console.log(`::notice file=${commandProp(path)}::only the version changes in this release pull request; no label needed.`);
  }

  if (generated.length > 0) {
    if (generatedCheck === '') {
      for (const path of generated) {
        blocked.push({
          path,
          message: `${path}: listed under "generated", but the caller sets no generated-check-command, so the copy cannot be verified.`,
        });
      }
    } else {
      console.log(`Generated copies changed (${commandData(generated.join(', '))}); running the generator check.`);
      const run = spawnSync('bash', ['-c', generatedCheck], { stdio: 'inherit' });
      if (run.status !== 0) {
        for (const path of generated) {
          blocked.push({
            path,
            message: `${path}: changed, but it does not match the generator output. It is a copy and is not edited by hand: revert the edit, or regenerate it and commit the result.`,
          });
        }
      }
    }
  }

  for (const { path, message } of blocked) console.log(`::error file=${commandProp(path)}::${commandData(message)}`);
  for (const { path, message } of approvable) {
    if (approved) {
      console.log(`::notice file=${commandProp(path)}::approved by label ${APPROVAL_LABEL}: ${commandData(message)}`);
    } else {
      console.log(
        `::warning file=${commandProp(path)}::${commandData(message)} Waiting for human approval: if a human decided this change, they add the pull request label ${APPROVAL_LABEL}.`,
      );
    }
  }
  process.exit(exitCode(blocked.length, approved ? 0 : approvable.length, base));
}

/** The verdict line of --approval-carries; paths in the reason stay on one line. */
export const approvalLine = (carries, reason) => `Approval ${carries ? 'kept' : 'revoked'}: ${commandData(reason)}.`;

async function approvalMain() {
  const [base, before, head] = process.argv.slice(3);
  if (!base || !before || !head) {
    console.error('usage: protected-files.mjs --approval-carries <base-ref> <before-sha> <head-sha>');
    process.exit(1);
  }
  const { carries, reason } = await approvalCarries(base, before, head);
  console.log(approvalLine(carries, reason));
  process.exit(carries ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await (process.argv[2] === '--approval-carries' ? approvalMain() : main());
}
