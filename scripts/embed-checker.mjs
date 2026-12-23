// Copies the recipe's code into the workflows that run it, between heredoc
// markers: checker/protected-files.mjs into protected-files.yml (once per job
// that runs it) and the Review check (review/ and the checker it imports) into
// review.yml. A reusable workflow cannot check out its own private repo from the
// caller, so the code travels inside the workflow.
//   node scripts/embed-checker.mjs          write the embedded copies
//   node scripts/embed-checker.mjs --check  exit 1 when a copy is stale
import { readFileSync, writeFileSync } from 'node:fs';

const PROTECTED = '.github/workflows/protected-files.yml';
const REVIEW = '.github/workflows/review.yml';
const embedOf = (workflow, source, target, marker) => ({
  workflow,
  source,
  open: `cat > "$RUNNER_TEMP/${target}" <<'${marker}'`,
  close: marker,
});
const EMBEDS = [
  embedOf(PROTECTED, 'checker/protected-files.mjs', 'protected-files.mjs', 'CHECKER'),
  embedOf(REVIEW, 'checker/protected-files.mjs', 'recipe/checker/protected-files.mjs', 'CHECKER'),
  embedOf(REVIEW, 'review/review.mjs', 'recipe/review/review.mjs', 'REVIEW'),
  embedOf(REVIEW, 'review/standard-review.md', 'recipe/review/standard-review.md', 'STANDARD'),
  embedOf(REVIEW, 'review/package.json', 'recipe/review/package.json', 'PACKAGE'),
  embedOf(REVIEW, 'review/package-lock.json', 'recipe/review/package-lock.json', 'LOCKFILE'),
];

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** Workflow text with `source` written between every `open` line and its `close`. */
function embed(text, { workflow, source, open, close }) {
  const content = readFileSync(source, 'utf8');
  if (content.includes('${{')) fail(`${source} contains "\${{", which GitHub Actions would expand.`);
  const body = content.replace(/\n$/, '').split('\n');
  if (body.some((line) => line.trim() === close)) fail(`${source} contains a line "${close}", which would end the heredoc.`);
  const lines = text.split('\n');
  const out = [];
  let copies = 0;
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    if (lines[i].trim() !== open) continue;
    const end = lines.findIndex((line, j) => j > i && line.trim() === close);
    if (end === -1) fail(`${workflow}: heredoc opened on line ${i + 1} is not closed`);
    const indent = lines[i].slice(0, lines[i].indexOf(open));
    for (const line of body) out.push(line === '' ? '' : indent + line);
    i = end - 1;
    copies++;
  }
  if (copies === 0) fail(`${workflow}: heredoc markers for ${source} not found`);
  return { text: out.join('\n'), copies };
}

const check = process.argv.includes('--check');
let stale = false;
for (const workflow of [...new Set(EMBEDS.map((e) => e.workflow))]) {
  const current = readFileSync(workflow, 'utf8');
  let next = current;
  const done = [];
  for (const e of EMBEDS.filter((x) => x.workflow === workflow)) {
    const result = embed(next, e);
    next = result.text;
    done.push(`${e.source} (${result.copies}x)`);
  }
  if (!check) {
    writeFileSync(workflow, next);
    console.log(`${workflow} updated: ${done.join(', ')}.`);
  } else if (next !== current) {
    console.error(`${workflow} embeds a stale copy; run node scripts/embed-checker.mjs`);
    stale = true;
  } else {
    console.log(`${workflow} embeds the current ${done.join(', ')}.`);
  }
}
if (stale) process.exit(1);
