// Local checks for the browser modules. No service, model or credentials needed.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Script, createContext} from 'node:vm';

const read = name => readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
const html = read('dist/index.html');
assert.equal(html, read('index.html'));
assert.equal(html, read('JARVIS_iPhone_Startup_Fix.html'));
let scripts = 0, datasets = 0;
for (const [, attrs, code] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
  if (attrs.includes('application/json')) {
    JSON.parse(code);
    datasets++;
  } else {
    new Script(code);
    scripts++;
  }
}
assert.equal(scripts, 5);
assert.equal(datasets, 3);

const browser = createContext({});
for (const name of ['chat-conversions', 'chat-skills', 'chat-followup', 'chat-tasks']) {
  const source = read('public/' + name + '.js');
  assert.ok(html.includes(source), name + ' differs from the embedded client');
  new Script(source, {filename: name + '.js'}).runInContext(browser);
}
const {JarvisChatSkills: skills, JarvisFollowup: followup, JarvisChatTasks: tasks} = browser;
const first = skills.route("What's 18 × 24?");
const previous = followup.remember(first, false, 0);
const second = followup.resolve(previous, 'Divide that by 6', 1000);
assert.match(await skills.local(first[0]), / = 432\.$/);
assert.match(await skills.local(skills.route(second.message)[0]), / = 72\.$/);
assert.equal(followup.resolve(previous, 'Divide that by 6', 300000), null);
assert.equal(followup.resolve(previous, 'Other topic', 1000), null);

const draft = [];
const intent = tasks.parse('Add a task to test the microphone');
const proposal = tasks.propose(intent, draft);
assert.equal(proposal.label, 'Add task');
assert.equal(draft.length, 0);
const added = tasks.apply(proposal, draft, 'test');
assert.equal(added.tasks[0].text, 'test the microphone');
assert.throws(() => tasks.apply(proposal, draft, 'replay'), /review/i);
const stale = tasks.propose(intent, draft);
assert.throws(() => tasks.apply(stale, added.tasks, 'other'), /changed/i);
console.log('Dashboard, chat follow-ups, context expiry and task approvals passed.');

const {investigate} = await import('../../src/research-planner.mjs');
const {visualMatch} = await import('../../src/visual-match.mjs');
const {countImprovements} = await import('../../src/regression-counts.mjs');
const article = {url: 'https://example.org/notes', title: 'Local memory', excerpt: 'Storage'};
const unreviewed = investigate('memory', 'quick', () => [article, article]);
assert.equal(unreviewed.results.length, 1);
assert.deepEqual(unreviewed.unverified, ['memory']);
const verified = investigate('memory', 'quick', () => [{...article, status: 'verified'}]);
assert.equal(verified.reviewed, 1);
assert.deepEqual(verified.unverified, []);
assert.equal(investigate('memory', 'deep', () => [{...article, status: 'retracted'}]).results.length, 0);
const fingerprint = visualMatch(new Uint8Array(9 * 8 * 4));
assert.equal(visualMatch(fingerprint, fingerprint), 100);
assert.throws(() => visualMatch([0]), /raster/);
const comparison = countImprovements('1010', '0111');
assert.equal(comparison.gains, 2);
assert.equal(comparison.regressions, 1);
assert.throws(() => countImprovements('10', '1'), /aligned/);
console.log('Research evidence, image fingerprints and regression counts passed.');
