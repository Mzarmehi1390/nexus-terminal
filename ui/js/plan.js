(() => {
  'use strict';

  // Pure helpers for planning drafts. The board keeps its state local; these
  // functions turn planner output into an editable draft and find problems
  // before the user approves anything.

  const PRIORITIES = new Set(['high', 'normal', 'low']);

  function clip(value, max) {
    return typeof value === 'string' ? value.slice(0, max) : '';
  }

  function normalizeFile(raw, root) {
    let value = String(raw || '').trim().replace(/^["']|["']$/g, '').replace(/\\/g, '/');
    if (!value) return '';
    const base = String(root || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (base && value.toLowerCase().startsWith(base.toLowerCase() + '/')) {
      value = value.slice(base.length + 1);
    }
    value = value.replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/{2,}/g, '/');
    if (!value || value === '.' || value.toLowerCase().startsWith('.nexus-terminal/')) return '';
    return value.slice(0, 260);
  }

  function normalizeFiles(input, root) {
    let list = input;
    if (typeof input === 'string') list = input.split(/[\r\n,]+/);
    if (!Array.isArray(list)) return [];
    const out = [];
    const seen = new Set();
    for (const item of list) {
      const path = normalizeFile(item, root);
      if (!path) continue;
      const key = path.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(path);
      if (out.length >= 80) break;
    }
    return out;
  }

  function agentFromRaw(raw, agents) {
    if (!raw) return null;
    const wanted = typeof raw === 'object'
      ? String(raw.command || raw.id || raw.name || '')
      : String(raw);
    const key = wanted.trim().toLowerCase();
    if (!key) return null;
    for (const agent of agents || []) {
      if (!agent || typeof agent.command !== 'string') continue;
      if ([agent.command, agent.id, agent.name].some((v) => typeof v === 'string' && v.toLowerCase() === key)) {
        return { id: clip(agent.id, 80), name: clip(agent.name, 80) || agent.command, command: agent.command };
      }
    }
    return null;
  }

  function extractJson(text) {
    const raw = String(text || '').replace(/^\uFEFF/, '').trim();
    if (!raw) return null;
    const attempts = new Set([raw]);
    const fence = /```(?:json)?\s*([\s\S]*?)```/gi;
    let match;
    while ((match = fence.exec(raw))) attempts.add(match[1].trim());
    for (const candidate of attempts) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && (Array.isArray(parsed) || typeof parsed === 'object')) return parsed;
      } catch {
        // Not the JSON block itself; try the balanced objects below.
      }
    }
    for (let start = 0; start < raw.length; start++) {
      const first = raw[start];
      if (first !== '{' && first !== '[') continue;
      const stack = [];
      let inString = false;
      let escaped = false;
      for (let i = start; i < raw.length; i++) {
        const ch = raw[i];
        if (inString) {
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === '"') inString = false;
          continue;
        }
        if (ch === '"') {
          inString = true;
        } else if (ch === '{' || ch === '[') {
          stack.push(ch === '{' ? '}' : ']');
        } else if (ch === '}' || ch === ']') {
          if (stack.pop() !== ch) break;
          if (!stack.length) {
            try {
              return JSON.parse(raw.slice(start, i + 1));
            } catch {
              break;
            }
          }
        }
      }
    }
    return null;
  }

  function nextLocalId(subtasks) {
    let max = 0;
    for (const item of subtasks || []) {
      const match = /^s(\d+)$/.exec(item.localId || '');
      if (match) max = Math.max(max, Number(match[1]));
    }
    return 's' + (max + 1);
  }

  function normalizeDraft(raw, agents, root) {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'The planner did not return a JSON plan.' };
    let list;
    let summary = '';
    if (Array.isArray(raw)) {
      list = raw;
    } else {
      summary = clip(raw.summary || raw.overview || '', 2000).trim();
      list = raw.subtasks || raw.tasks || raw.steps || raw.items;
    }
    if (!Array.isArray(list) || !list.length) {
      return { ok: false, error: 'The planner returned no subtasks. Try a clearer goal or another planner.' };
    }
    const modelIds = new Map();
    const localToRawDeps = [];
    const subtasks = [];
    let count = 0;
    for (const entry of list) {
      if (count >= 30) break;
      const item = typeof entry === 'string' ? { title: entry } : entry;
      if (!item || typeof item !== 'object') continue;
      count++;
      const localId = 's' + count;
      const modelId = String(item.id || item.key || item.ref || 'step-' + count).trim() || 'step-' + count;
      if (!modelIds.has(modelId)) modelIds.set(modelId, localId);
      const files = item.relatedFiles || item.related_files || item.files || item.paths || [];
      const criteria = item.acceptance || item.acceptanceCriteria || item.acceptance_criteria ||
        item.criteria || item.definitionOfDone ||
        (Array.isArray(item.acceptance) ? item.acceptance.join('\n') : '');
      const priority = String(item.priority || '').toLowerCase();
      const deps = item.dependsOn || item.depends_on || item.dependencies || item.deps || [];
      const depList = Array.isArray(deps) ? deps : String(deps).split(/[\r\n,]+/);
      localToRawDeps.push({ localId, raw: depList });
      subtasks.push({
        localId,
        title: clip(String(item.title || item.name || item.task || ''), 160).trim(),
        desc: clip(String(item.description || item.details || item.desc || ''), 4000),
        priority: PRIORITIES.has(priority) ? priority : 'normal',
        assignee: agentFromRaw(item.suggestedAgent || item.suggested_agent || item.assignee || item.agent || item.owner, agents),
        acceptance: clip(Array.isArray(criteria) ? criteria.join('\n') : String(criteria), 4000),
        relatedFiles: normalizeFiles(files, root),
        dependsOn: [],
      });
    }
    if (!subtasks.length) {
      return { ok: false, error: 'The planner returned no usable subtasks. Try again.' };
    }
    const byLocal = new Map(subtasks.map((item) => [item.localId, item]));
    const byTitle = new Map(subtasks.filter((item) => item.title.trim())
      .map((item) => [item.title.trim().toLowerCase(), item.localId]));
    for (const { localId, raw } of localToRawDeps) {
      const item = byLocal.get(localId);
      const deps = [];
      for (const entry of raw) {
        const ref = entry && typeof entry === 'object' ? (entry.id || entry.ref || entry.title || '') : entry;
        const key = String(ref).trim();
        const mapped = modelIds.get(key) || byTitle.get(key.toLowerCase());
        if (mapped && mapped !== localId && !deps.includes(mapped) && byLocal.has(mapped)) deps.push(mapped);
      }
      item.dependsOn = deps.slice(0, 30);
    }
    return { ok: true, draft: { summary, subtasks } };
  }

  function parsePlan(value, agents, root) {
    const raw = typeof value === 'string' ? extractJson(value) : value;
    if (!raw) return { ok: false, error: 'The planner output was not valid JSON.' };
    return normalizeDraft(raw, agents || [], root || '');
  }

  function fileScope(path) {
    let clean = normalizeFile(path, '');
    if (!clean) return '';
    const wildcard = clean.search(/[*?\[\]]/);
    if (wildcard >= 0) {
      clean = clean.slice(0, wildcard);
      const slash = clean.lastIndexOf('/');
      clean = slash >= 0 ? clean.slice(0, slash) : '';
    }
    return clean.replace(/\/+$/, '').toLowerCase();
  }

  function scopesOverlap(a, b) {
    const x = fileScope(a);
    const y = fileScope(b);
    if (x === '' || y === '') return true;
    return x === y || x.startsWith(y + '/') || y.startsWith(x + '/');
  }

  function dependencyPath(subtasks, fromId, toId) {
    const byId = new Map(subtasks.map((item) => [item.localId, item]));
    const stack = [fromId];
    const seen = new Set();
    while (stack.length) {
      const id = stack.pop();
      if (id === toId) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      const item = byId.get(id);
      if (!item) continue;
      for (const dep of item.dependsOn || []) stack.push(dep);
    }
    return false;
  }

  function findCycles(subtasks) {
    const byId = new Map(subtasks.map((item) => [item.localId, item]));
    const color = new Map();
    const stack = [];
    const cycles = [];
    const seen = new Set();
    function visit(id) {
      color.set(id, 1);
      stack.push(id);
      const item = byId.get(id);
      for (const dep of item ? item.dependsOn || [] : []) {
        if (!byId.has(dep)) continue;
        const state = color.get(dep) || 0;
        if (state === 0) {
          visit(dep);
        } else if (state === 1) {
          const start = stack.indexOf(dep);
          const loop = stack.slice(start).concat(dep);
          const signature = Array.from(new Set(loop.slice(0, -1))).sort().join('|');
          if (!seen.has(signature)) {
            seen.add(signature);
            cycles.push(loop);
          }
        }
      }
      stack.pop();
      color.set(id, 2);
    }
    for (const item of subtasks) if (!color.get(item.localId)) visit(item.localId);
    return cycles;
  }

  function lineValue(value) {
    return String(value || '').trim();
  }

  function computeIssues(draft) {
    const subtasks = draft && Array.isArray(draft.subtasks) ? draft.subtasks : [];
    const blocking = [];
    const warnings = [];
    const byId = new Map(subtasks.map((item) => [item.localId, item]));
    const titleOf = (id) => lineValue(byId.get(id)?.title) || 'Untitled subtask';
    if (!subtasks.length) {
      blocking.push({ type: 'empty', text: 'Add at least one subtask for the plan.' });
    }
    for (const item of subtasks) {
      if (!lineValue(item.title)) {
        blocking.push({ type: 'missing-title', localId: item.localId, text: 'A subtask is missing its title.' });
      }
      if (!item.assignee) {
        blocking.push({
          type: 'missing-agent',
          localId: item.localId,
          text: `Assign an installed agent to "${titleOf(item.localId)}".`,
        });
      }
    }
    for (const item of subtasks) {
      item.dependsOn = Array.from(new Set((item.dependsOn || []).filter((id) => id !== item.localId && byId.has(id))));
    }
    for (const loop of findCycles(subtasks)) {
      blocking.push({
        type: 'cycle',
        ids: loop.slice(0, -1),
        text: 'Dependency cycle: ' + loop.map(titleOf).join(' → '),
      });
    }
    const overlaps = [];
    for (let i = 0; i < subtasks.length; i++) {
      for (let j = i + 1; j < subtasks.length; j++) {
        const a = subtasks[i];
        const b = subtasks[j];
        const shared = [];
        for (const fileA of a.relatedFiles || []) {
          for (const fileB of b.relatedFiles || []) {
            if (scopesOverlap(fileA, fileB)) {
              shared.push([fileA, fileB]);
              break;
            }
          }
        }
        if (!shared.length) continue;
        const ordered = dependencyPath(subtasks, a.localId, b.localId) || dependencyPath(subtasks, b.localId, a.localId);
        const example = shared[0][0] === shared[0][1] ? shared[0][0] : shared[0][0] + ' ↔ ' + shared[0][1];
        const text = `File overlap: "${titleOf(a.localId)}" and "${titleOf(b.localId)}" touch ${example}` +
          (ordered ? ' (ordered by dependency).' : ' (may run in parallel).');
        overlaps.push({ a: a.localId, b: b.localId, ordered, text });
      }
    }
    for (const overlap of overlaps) {
      warnings.push({ type: 'overlap', text: overlap.text, a: overlap.a, b: overlap.b, ordered: overlap.ordered });
    }
    return { blocking, warnings, overlaps, ready: blocking.length === 0 };
  }

  window.Nexus = window.Nexus || {};
  window.Nexus.plan = {
    normalizeFile, normalizeFiles, normalizeDraft, parsePlan, extractJson, nextLocalId,
    fileScope, scopesOverlap, findCycles, dependencyPath, computeIssues, agentFromRaw, lineValue,
  };
})();
