// Copies checker/protected-files.mjs into .github/workflows/protected-files.yml
// between the CHECKER heredoc markers, once per job that runs it. A reusable
// workflow cannot check out its own private repo from the caller, so the code
// travels inside the workflow.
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
const current = lines.join('\n');
const out = [];
let copies = 0;
for (let i = 0; i < lines.length; i++) {
  out.push(lines[i]);
  if (lines[i].trim() !== OPEN) continue;
  const end = lines.findIndex((line, j) => j > i && line.trim() === CLOSE);
  if (end === -1) {
    console.error(`${WORKFLOW}: heredoc opened on line ${i + 1} is not closed`);
    process.exit(1);
  }
  const indent = lines[i].slice(0, lines[i].indexOf(OPEN));
  for (const line of source.replace(/\n$/, '').split('\n')) out.push(line === '' ? '' : indent + line);
  i = end - 1;
  copies++;
}
if (copies === 0) {
  console.error(`${WORKFLOW}: heredoc markers not found`);
  process.exit(1);
}
const next = out.join('\n');

if (process.argv.includes('--check')) {
  if (next !== current) {
    console.error(`${WORKFLOW} embeds a stale ${SOURCE}; run node scripts/embed-checker.mjs`);
    process.exit(1);
  }
  console.log(`${WORKFLOW} embeds the current ${SOURCE} (${copies}x).`);
} else {
  writeFileSync(WORKFLOW, next);
  console.log(`${WORKFLOW} updated.`);
}
