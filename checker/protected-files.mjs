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
//   shrinkOnly  JSON file may only lose entries (waivers); anything else needs
//               the label.
//   generated   a copy produced by a generator: deleting or renaming is blocked;
//               adding or modifying passes only when the generator check
//               command (workflow input) succeeds.
// Always under `approval`: .github/workflows/**, .github/actions/**,
// .github/protected-files.json and the scanner configs (ALWAYS_APPROVAL).
//
// A human approves with the pull request label `human-approved`
// (HUMAN_APPROVED=1); a push or reopen revokes it.
//
//   node protected-files.mjs <base-ref>
//   env: HUMAN_APPROVED=1|0, GENERATED_CHECK=<shell command>
// Exit: 0 pass, 1 findings, 2 setup error. No dependencies.
import { execFileSync, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const APPROVAL_LABEL = 'human-approved';
export const CONFIG_PATH = '.github/protected-files.json';
export const ALWAYS_APPROVAL = Object.freeze([
  '.github/workflows/**',
  '.github/actions/**',
  CONFIG_PATH,
  '.gitleaks.toml',
  '.gitleaksignore',
  '.semgrepignore',
  '.github/zizmor.yml',
  'zizmor.yml',
]);
const KEYS = ['immutable', 'never', 'approval', 'shrinkOnly', 'generated'];

/** Glob to RegExp: `**` any depth, `*` within one segment, `?` one char. */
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
  return new RegExp(`^${re}$`);
}

const matcher = (globs) => {
  const res = globs.map(globToRegExp);
  return (path) => res.some((re) => re.test(path));
};

/** Validates the parsed config; returns it normalised or throws. */
export function parseConfig(text) {
  if (text === null || text === undefined || text.trim() === '') return normalise({});
  const raw = JSON.parse(text);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error(`${CONFIG_PATH} must be a JSON object`);
  }
  for (const key of Object.keys(raw)) {
    if (!KEYS.includes(key) && !key.startsWith('$')) {
      throw new Error(`${CONFIG_PATH}: unknown key "${key}" (allowed: ${KEYS.join(', ')})`);
    }
  }
  return normalise(raw);
}

function normalise(raw) {
  const out = {};
  for (const key of KEYS) {
    const value = raw[key] ?? [];
    if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
      throw new Error(`${CONFIG_PATH}: "${key}" must be an array of glob strings`);
    }
    out[key] = value;
  }
  out.approval = [...ALWAYS_APPROVAL, ...out.approval];
  return out;
}

/** `git diff --name-status --no-renames` lines to { status, path }. */
export function parseNameStatus(text) {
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
 * Pure rules. `changes` from parseNameStatus, `config` from parseConfig.
 * `read(path)` returns { before, after } file contents (shrinkOnly only).
 * Returns { blocked, approvable, generated }: `blocked` fails always,
 * `approvable` fails without the label, `generated` lists paths the caller
 * must verify with the generator check.
 */
export function evaluate(changes, config, read) {
  const is = Object.fromEntries(KEYS.map((key) => [key, matcher(config[key])]));
  const blocked = [];
  const approvable = [];
  const generated = [];
  for (const { status, path } of changes) {
    const onBase = status !== 'A';
    if (is.never(path) && onBase) {
      blocked.push({
        path,
        message: `${path} (${status}): this file is never edited in a pull request. Revert the change; if the file is wrong, say so in the issue and leave it to the maintainer.`,
      });
      continue;
    }
    if (is.approval(path)) {
      approvable.push({
        path,
        message: `${path} (${status}): CI workflows, the protected-files list, scanner configs and the paths this repo lists under "approval" are changed only with a human's decision. Revert the change and describe what is needed in the issue.`,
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
    if (is.shrinkOnly(path)) {
      let ok = false;
      if (status === 'M' || status === 'T') {
        try {
          const { before, after } = read(path);
          ok = onlyRemoves(JSON.parse(before), JSON.parse(after));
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
  return { blocked, approvable, generated };
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function main() {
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
    diff = git(['diff', '--name-status', '--no-renames', `${mergeBase}`, 'HEAD']);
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
    console.error(`::error file=${CONFIG_PATH}::invalid on the base branch: ${error.message}`);
    process.exit(2);
  }

  const { blocked, approvable, generated } = evaluate(parseNameStatus(diff), config, (path) => ({
    before: git(['show', `${mergeBase}:${path}`]),
    after: git(['show', `HEAD:${path}`]),
  }));

  if (generated.length > 0) {
    if (generatedCheck === '') {
      for (const path of generated) {
        blocked.push({
          path,
          message: `${path}: listed under "generated", but the caller sets no generated-check-command, so the copy cannot be verified.`,
        });
      }
    } else {
      console.log(`Generated copies changed (${generated.join(', ')}); running the generator check.`);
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

  for (const { path, message } of blocked) console.log(`::error file=${path}::${message}`);
  for (const { path, message } of approvable) {
    if (approved) {
      console.log(`::notice file=${path}::approved by label ${APPROVAL_LABEL}: ${message}`);
    } else {
      console.log(
        `::error file=${path}::${message} If a human decided this change, they add the pull request label ${APPROVAL_LABEL}.`,
      );
    }
  }
  const failed = blocked.length + (approved ? 0 : approvable.length);
  if (failed === 0) console.log(`Protected files: nothing blocked against ${base}.`);
  process.exit(failed === 0 ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
