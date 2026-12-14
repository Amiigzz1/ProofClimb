import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assessPanel, fingerprint } from '../skills/proofclimb/scripts/panel.mjs';

const cli = fileURLToPath(new URL('../skills/proofclimb/scripts/panel.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
function command(...args) {
  const result = run(...args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
function fixture(t, review = false) {
  const base = fs.mkdtempSync(join(tmpdir(), 'proofclimb-panel-'));
  t.after(() => fs.rmSync(base, { recursive: true }));
  const dir = join(base, 'session');
  const config = join(base, 'contract.json');
  fs.writeFileSync(config, JSON.stringify({
    judges: ['ada', 'ben', 'cy'], criteria: ['layout', 'copy'], brief: 'Can a reader find the next action?'
  }));
  function evidence(text) {
    const path = join(base, text);
    fs.mkdirSync(path);
    fs.writeFileSync(join(path, 'proof.txt'), text);
    return path;
  }
  const first = evidence('short');
  const initial = command('start', dir, config, first, ...(review ? ['--review'] : []));
  return { dir, initial, first, evidence, config };
}

function submit(job, values = {}) {
  const { kind, folder, reply } = job;
  const packet = basename(folder);
  let answer;
  if (kind === 'compare') {
    const pick = values.prefer ? ['A', 'B'].find(side =>
      fs.readFileSync(join(folder, side, 'proof.txt'), 'utf8') === values.prefer) : 'same';
    answer = { packet, pick, why: 'Synthetic comparison' };
  } else {
    const scores = { layout: 8, copy: 8, overall: 8, ...values.scores };
    answer = { packet, scores, verdict: 'Synthetic score',
      findings: [{ severity: values.severity || 'low', evidence: 'proof.txt', issue: 'Missing detail' }] };
  }
  fs.writeFileSync(reply, JSON.stringify(answer));
}

test('one-off review binds replies, stays read-only and cannot become a climb', t => {
  const { dir, initial, first, config } = fixture(t, true);
  assert.equal(initial.jobs.length, 3);
  assert.equal(initial.evidence, fingerprint(first));
  initial.jobs.forEach(job => submit(job));
  const before = fingerprint(dir);
  const result = command('check', dir, '0');
  assert.equal(result.decision, 'review');
  assert.equal(result.noise, null);
  assert.equal(result.contract, initial.contract);
  assert.notEqual(run('round', dir, '1', '0', first).status, 0);
  assert.notEqual(run('start', dir, config, first).status, 0);
  const blocked = join(first, 'overlap');
  assert.notEqual(run('start', blocked, config, first).status, 0);
  assert.equal(fs.existsSync(blocked), false);
  assert.equal(fingerprint(dir), before);
  const reply = initial.jobs[0].reply;
  const changed = JSON.parse(fs.readFileSync(reply, 'utf8'));
  fs.writeFileSync(reply, JSON.stringify({ ...changed, verdict: 'A different verdict' }));
  assert.notEqual(assessPanel(dir, 0).verdictHash, result.verdictHash);
});

test('blind majority, measured noise, individual veto and high severity', t => {
  const { dir, initial, evidence } = fixture(t);
  assert.equal(initial.jobs.length, 6);
  initial.jobs.forEach(job => submit(job, { scores: job.kind === 'repeat' ? { copy: 6 } : {} }));
  const baseline = assessPanel(dir, 0);
  assert.equal(baseline.decision, 'baseline');
  assert.equal(baseline.noise, 2);
  const a = command('round', dir, 'a', '0', evidence('helpful'));
  for (const job of a.jobs) {
    if (job.kind === 'compare') assert.deepEqual(fs.readdirSync(job.folder).sort(), ['A', 'B', 'BRIEF.md']);
    submit(job, { scores: { layout: 6, overall: 9 }, prefer: job.judge === 'cy' ? 'short' : 'helpful' });
  }
  const win = assessPanel(dir, 'a');
  assert.equal(win.decision, 'keep');
  assert.equal(win.keptEvidence, baseline.evidence);
  assert.equal(win.targetMet, true);
  assert.deepEqual(win.votes, { new: 2, kept: 1, same: 0 });
  const b = command('round', dir, 'b', 'a', evidence('verbose'));
  b.jobs.forEach(job => submit(job, { prefer: 'verbose', scores: { copy: job.judge === 'ada' ? 5 : 8 } }));
  const loss = assessPanel(dir, 'b');
  assert.equal(loss.kept, 'a');
  assert.equal(loss.decision, 'reject');
  assert.deepEqual(loss.drops, [{ judge: 'ada', key: 'copy', delta: -3 }]);
  assert.notEqual(run('round', dir, 'invalid', 'b', evidence('unused')).status, 0);
  const c = command('round', dir, 'c', '0', evidence('compact'));
  c.jobs.forEach(job => submit(job, { prefer: 'compact', scores: { overall: 10 }, severity: 'high' }));
  assert.equal(assessPanel(dir, 'c').decision, 'keep');
  assert.equal(assessPanel(dir, 'c').targetMet, false);
});

test('ties fail, incomplete, stale and invalid replies stay pending', t => {
  const { dir, initial, evidence } = fixture(t);
  initial.jobs.forEach(job => submit(job));
  assert.equal(assessPanel(dir, '0').noise, 1);
  const round = command('round', dir, '1', '0', evidence('long'));
  const [score, second, , compare] = round.jobs;
  round.jobs.slice(1).forEach(job => submit(job, { prefer: { ben: 'short' }[job.judge] }));
  assert.equal(assessPanel(dir, '1').decision, 'pending');
  fs.copyFileSync(second.reply, score.reply);
  assert.equal(assessPanel(dir, '1').decision, 'pending');
  submit(score, { scores: { layout: 11 } });
  assert.equal(assessPanel(dir, '1').decision, 'pending');
  submit(score, { severity: 'unknown' });
  assert.equal(assessPanel(dir, '1').decision, 'pending');
  submit(score);
  submit(compare, { prefer: 'long' });
  const loss = assessPanel(dir, '1');
  assert.equal(loss.decision, 'reject');
  assert.deepEqual(loss.votes, { new: 1, kept: 1, same: 1 });
  submit(initial.jobs[0], { scores: { copy: 9 } });
  assert.equal(assessPanel(dir, '1').decision, 'pending');
});

test('edited evidence or changed settings cannot authorize a result', t => {
  const { dir, initial } = fixture(t);
  initial.jobs.forEach(job => submit(job));
  const packet = initial.jobs[0].folder;
  const capture = join(packet, 'capture', 'proof.txt');
  fs.writeFileSync(capture, 'edit');
  assert.equal(assessPanel(dir, 0).decision, 'pending');
  fs.writeFileSync(capture, 'short');
  assert.equal(assessPanel(dir, 0).decision, 'baseline');
  const plan = join(dir, 'plan.json');
  const parsed = JSON.parse(fs.readFileSync(plan, 'utf8'));
  fs.writeFileSync(plan, JSON.stringify({ ...parsed, brief: 'Different context' }));
  assert.equal(assessPanel(dir, 0).decision, 'pending');
});
