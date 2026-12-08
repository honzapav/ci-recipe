// Copies checker/protected-files.mjs into .github/workflows/protected-files.yml
// between the CHECKER heredoc markers. A reusable workflow cannot check out its
// own private repo from the caller, so the code travels inside the workflow.
//   node scripts/embed-checker.mjs          write the embedded copy
//   node scripts/embed-checker.mjs --check  exit 1 when the copy is stale
import { readFileSync, writeFileSync } from 'node:fs';

const WORKFLOW = '.github/workflows/protected-files.yml';
const SOURCE = 'checker/protected-files.mjs';
const OPEN = `cat > "$RUNNER_TEMP/protected-files.mjs" <<'CHECKER'`;
const CLOSE = 'CHECKER';

const source = readFileSync(SOURCE, 'utf8');
if (source.includes('${{')) {
  console.error(`${SOURCE} contains "\${{", which GitHub Actions would expand.`);
  process.exit(1);
}
const lines = readFileSync(WORKFLOW, 'utf8').split('\n');
const start = lines.findIndex((line) => line.trim() === OPEN);
const end = lines.findIndex((line, i) => i > start && line.trim() === CLOSE);
if (start === -1 || end === -1) {
  console.error(`${WORKFLOW}: heredoc markers not found`);
  process.exit(1);
}
const indent = lines[start].slice(0, lines[start].indexOf(OPEN));
const body = source
  .replace(/\n$/, '')
  .split('\n')
  .map((line) => (line === '' ? '' : indent + line));
const next = [...lines.slice(0, start + 1), ...body, ...lines.slice(end)].join('\n');
const current = lines.join('\n');

if (process.argv.includes('--check')) {
  if (next !== current) {
    console.error(`${WORKFLOW} embeds a stale ${SOURCE}; run node scripts/embed-checker.mjs`);
    process.exit(1);
  }
  console.log(`${WORKFLOW} embeds the current ${SOURCE}.`);
} else {
  writeFileSync(WORKFLOW, next);
  console.log(`${WORKFLOW} updated.`);
}
