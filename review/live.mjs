// Manual run of the review with a REAL model call (it costs API money). The
// pull request is the fixture repository and GitHub is a stub, so nothing is
// written anywhere; the verdict and the token usage are printed.
//
//   ANTHROPIC_API_KEY=... node review/live.mjs [model]
// Started by hand from .github/workflows/review-live.yml. Never part of CI.
// Exit: 0 when the review ran and blocked the broken discount, 1 otherwise.
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { CHECK_RUN, FIXTURE_PR, REPO, fakeGithub, makeFixture } from './fixture.mjs';
import { CHECK_BLOCKING, DEFAULT_MODEL, fetchCommits, runReview } from './review.mjs';

if (!process.env.ANTHROPIC_API_KEY) {
  console.error('ANTHROPIC_API_KEY is not set.');
  process.exit(1);
}
const fixture = makeFixture();
const github = fakeGithub(fixture);
const result = await runReview(
  {
    repo: REPO,
    prNumber: FIXTURE_PR,
    headSha: fixture.headSha,
    checkRunId: CHECK_RUN,
    token: '',
    remote: fixture.dir,
    model: process.argv[2] || DEFAULT_MODEL,
    ciChecks: /^CI \/ /,
    ciTimeoutMs: 60_000,
    sensitiveGlobs: [],
    lightMaxLines: 200,
  },
  {
    gh: github.gh,
    anthropic: { Anthropic, client: new Anthropic() },
    fetchCommits,
    workDir: mkdtempSync(path.join(os.tmpdir(), 'review-live-')),
    standard: readFileSync(new URL('./standard-review.md', import.meta.url), 'utf8'),
    sleep: async () => {},
  },
);
console.log(`conclusion: ${result.conclusion}\n\n${result.summary}\n`);
console.log('PR review that would be posted:', JSON.stringify(github.state.reviews, null, 2));
console.log('Issues that would be created:', JSON.stringify(github.state.issues, null, 2));
process.exit(result.conclusion === 'failure' && result.title.startsWith(CHECK_BLOCKING) ? 0 : 1);
