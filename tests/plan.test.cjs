const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const src = readFileSync(path.join(__dirname, '../ui/js/plan.js'), 'utf8');
function loadPlan() {
  const window = { Nexus: {} };
  vm.runInNewContext(src, { window });
  return window.Nexus.plan;
}

const agents = [
  { id: 'codex', name: 'Codex', command: 'codex' },
  { id: 'claude', name: 'Claude Code', command: 'claude' },
];

test('planner JSON is parsed from fences or prose, files are scoped and agents suggested', () => {
  const plan = loadPlan();
  const text = 'Here is the plan:\n```json\n' + JSON.stringify({
    summary: 'Ship login',
    subtasks: [
      { id: 'a', title: 'API', acceptance: 'returns 200', relatedFiles: ['C:\\proj\\src\\api.js', 'src/shared/*'], suggestedAgent: 'codex' },
      { id: 'b', title: 'UI', dependsOn: ['a'], suggestedAgent: 'Claude Code', relatedFiles: 'src/ui\nsrc/api.js' },
    ],
  }) + '\n```';
  const parsed = plan.parsePlan(text, agents, 'C:/proj');
  assert.equal(parsed.ok, true);
  assert.equal(parsed.draft.summary, 'Ship login');
  assert.equal(parsed.draft.subtasks.length, 2);
  assert.equal(parsed.draft.subtasks[0].assignee.command, 'codex');
  assert.equal(parsed.draft.subtasks[1].assignee.command, 'claude');
  assert.deepEqual(Array.from(parsed.draft.subtasks[0].relatedFiles), ['src/api.js', 'src/shared/*']);
  assert.deepEqual(Array.from(parsed.draft.subtasks[1].dependsOn), ['s1']);
  assert.equal(plan.parsePlan('not json at all', agents, '').ok, false);
});

test('draft issues show cycles, missing agents and parallel or ordered file overlap', () => {
  const plan = loadPlan();
  const parsed = plan.parsePlan({
    subtasks: [
      { id: 'a', title: 'A', suggestedAgent: 'nobody', relatedFiles: ['src/auth'] },
      { id: 'b', title: 'B', suggestedAgent: 'codex', relatedFiles: ['src/auth/login.js'], dependsOn: ['a'] },
      { id: 'c', title: 'C', suggestedAgent: 'claude', relatedFiles: ['src/auth/**'] },
    ],
  }, agents, '');
  assert.equal(parsed.ok, true);
  let issues = plan.computeIssues(parsed.draft);
  assert.ok(issues.blocking.some(item => item.type === 'missing-agent'));
  assert.ok(issues.overlaps.some(item => item.a === 's1' && item.b === 's2' && item.ordered));
  assert.ok(issues.overlaps.some(item => item.a === 's1' && item.b === 's3' && !item.ordered));
  // Make a cycle; approval must become blocked with a readable chain.
  parsed.draft.subtasks[0].dependsOn = ['s2'];
  parsed.draft.subtasks[0].assignee = { id: 'codex', name: 'Codex', command: 'codex' };
  issues = plan.computeIssues(parsed.draft);
  const cycle = issues.blocking.find(item => item.type === 'cycle');
  assert.ok(cycle);
  assert.match(cycle.text, /A.*B.*A/);
  assert.equal(issues.ready, false);
  // Fix the cycle and require every task to have an installed agent.
  parsed.draft.subtasks[0].dependsOn = [];
  issues = plan.computeIssues(parsed.draft);
  assert.equal(issues.ready, true);
});
