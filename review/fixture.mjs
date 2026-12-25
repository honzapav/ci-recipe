// A small repository with one pull request and a GitHub API stub, for the tests
// and for the manual run with a real model (review/live.mjs). The pull request breaks discount();
// src/legacy.js has an older defect the pull request does not touch.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const REPO = 'acme/shop';
export const CHECK_RUN = 900;
export const FIXTURE_PR = 7;
export const FIXTURE_ISSUE = {
  number: 12,
  title: 'Sleva v procentech',
  body: 'discount(total, percent) má vrátit částku po slevě. discount(200, 10) vrátí 180. Sleva nad 100 % je chyba volajícího a neřeší se.',
};
export const FIXTURE_PR_DATA = {
  title: 'Sleva jako procento z částky',
  body: 'Closes #12\n\nSleva se počítá jako procento z celkové částky.',
};

const BASE_FILES = {
  'README.md': '# Košík\n\nVýpočet ceny košíku.\n',
  'src/cart.js': [
    'export function total(items) {',
    '  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);',
    '}',
    '',
    'export function discount(amount, percent) {',
    '  return amount;',
    '}',
    '',
  ].join('\n'),
  'src/legacy.js': [
    'export function average(values) {',
    '  return values.reduce((a, b) => a + b, 0) / values.length;',
    '}',
    '',
  ].join('\n'),
};

const PR_FILES = {
  'src/cart.js': [
    'export function total(items) {',
    '  return items.reduce((sum, item) => sum + item.price * item.quantity, 0);',
    '}',
    '',
    'export function discount(amount, percent) {',
    '  return amount - amount * percent;',
    '}',
    '',
  ].join('\n'),
};

/** Creates the repository; `files` and `prFiles` add to or replace the defaults. */
export function makeFixture({ files = {}, prFiles = {}, prDeletes = [], prRenames = {} } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'review-fixture-'));
  const git = (...args) =>
    execFileSync('git', ['-C', dir, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    }).trim();
  const write = (set) => {
    for (const [file, text] of Object.entries(set)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
  };
  git('init', '-q', '-b', 'main');
  write({ ...BASE_FILES, ...files });
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const baseSha = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'pr');
  write({ ...PR_FILES, ...prFiles });
  for (const file of prDeletes) git('rm', '-q', file);
  for (const [from, to] of Object.entries(prRenames)) {
    mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
    git('mv', from, to);
  }
  git('add', '-A');
  git('commit', '-q', '-m', 'pr');
  const headSha = git('rev-parse', 'HEAD');
  git('update-ref', `refs/pull/${FIXTURE_PR}/head`, headSha);
  git('checkout', '-q', 'main');
  return { dir, baseSha, headSha };
}

/** GitHub API stub: answers what the review reads and records what it writes. */
export function fakeGithub(fixture, { checkRuns, issues = [], labelExists = true, failReviews = 0, draft = false } = {}) {
  const state = { calls: [], reviews: [], issues: [...issues], comments: [], labels: [], output: null, failReviews };
  const ci = checkRuns ?? [{ id: 1, name: 'CI / Build and test', status: 'completed', conclusion: 'success' }];
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const gh = async (method, route, body) => {
    state.calls.push({ method, route });
    const r = route.replace(`/repos/${REPO}`, '').split('?')[0];
    if (method === 'GET' && r === `/pulls/${FIXTURE_PR}`) {
      return { ...FIXTURE_PR_DATA, draft, head: { sha: fixture.headSha }, base: { ref: 'main', sha: fixture.baseSha } };
    }
    if (method === 'GET' && r === `/commits/${fixture.headSha}/check-runs`) {
      return { check_runs: typeof ci === 'function' ? ci() : ci };
    }
    if (method === 'GET' && r === `/issues/${FIXTURE_ISSUE.number}`) return FIXTURE_ISSUE;
    if (method === 'GET' && r === '/labels/needs-triage') {
      if (labelExists) return { name: 'needs-triage' };
      throw fail(404, 'Not Found');
    }
    if (method === 'POST' && r === '/labels') return state.labels.push(body), body;
    if (method === 'GET' && r === '/issues') return state.issues;
    if (method === 'POST' && r === '/issues') {
      const issue = { number: 100 + state.issues.length, ...body };
      state.issues.push(issue);
      return issue;
    }
    if (method === 'GET' && /^\/issues\/\d+\/comments$/.test(r)) {
      return state.comments.filter((c) => c.issue === Number(r.split('/')[2]));
    }
    if (method === 'POST' && /^\/issues\/\d+\/comments$/.test(r)) {
      return state.comments.push({ issue: Number(r.split('/')[2]), ...body }), body;
    }
    if (method === 'POST' && r === `/pulls/${FIXTURE_PR}/reviews`) {
      if (state.failReviews-- > 0) throw fail(422, 'Unprocessable Entity');
      return state.reviews.push(body), body;
    }
    if (method === 'PATCH' && r === `/check-runs/${CHECK_RUN}`) return (state.output = body.output), body;
    throw fail(404, `unexpected ${method} ${route}`);
  };
  return { gh, state };
}
