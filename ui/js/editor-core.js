(() => {
  'use strict';

  // Pure helpers for the multi-file editor: language detection, text direction,
  // path handling, quick-open ranking, line diffs and task references. Keeping
  // these free of DOM and CodeMirror code lets them be tested on their own.

  const N = window.Nexus;

  const MIME_BY_EXT = {
    js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript', jsx: 'text/javascript',
    json: 'application/json', jsonc: 'application/json', webmanifest: 'application/json',
    ts: 'text/typescript', tsx: 'text/typescript', mts: 'text/typescript', cts: 'text/typescript',
    css: 'text/css', scss: 'text/x-scss', less: 'text/x-less', gss: 'text/x-gss',
    html: 'text/html', htm: 'text/html', xhtml: 'text/html', vue: 'text/html', svelte: 'text/html',
    xml: 'application/xml', svg: 'application/xml', xsl: 'application/xml',
    xslt: 'application/xml', plist: 'application/xml', csproj: 'application/xml',
    props: 'application/xml', targets: 'application/xml',
    md: 'text/x-markdown', markdown: 'text/x-markdown', mdx: 'text/x-markdown',
    py: 'text/x-python', pyw: 'text/x-python', pyi: 'text/x-python', pyx: 'text/x-python',
    rs: 'text/rust',
    c: 'text/x-csrc', h: 'text/x-csrc', ino: 'text/x-csrc',
    cpp: 'text/x-c++src', cxx: 'text/x-c++src', cc: 'text/x-c++src',
    hpp: 'text/x-c++src', hh: 'text/x-c++src', hxx: 'text/x-c++src',
    cs: 'text/x-csharp', java: 'text/x-java', kt: 'text/x-kotlin', kts: 'text/x-kotlin',
    scala: 'text/x-scala', groovy: 'text/x-groovy', gradle: 'text/x-groovy',
    go: 'text/x-go', rb: 'text/x-ruby', php: 'application/x-httpd-php', lua: 'text/x-lua',
    ps1: 'application/x-powershell', psm1: 'application/x-powershell', psd1: 'application/x-powershell',
    sh: 'text/x-sh', bash: 'text/x-sh', zsh: 'text/x-sh', fish: 'text/x-sh', ksh: 'text/x-sh',
    sql: 'text/x-sql', mysql: 'text/x-mysql', pgsql: 'text/x-pgsql', sqlite: 'text/x-sqlite',
    mssql: 'text/x-mssql',
    yml: 'text/x-yaml', yaml: 'text/x-yaml',
    toml: 'text/x-toml', ini: 'text/x-ini', cfg: 'text/x-properties',
    conf: 'text/x-properties', properties: 'text/x-properties', env: 'text/x-properties',
    swift: 'text/x-swift',
  };

  const LABEL_BY_MIME = {
    'text/javascript': 'JavaScript',
    'application/json': 'JSON',
    'text/typescript': 'TypeScript',
    'text/css': 'CSS',
    'text/x-scss': 'SCSS',
    'text/x-less': 'Less',
    'text/x-gss': 'GSS',
    'text/html': 'HTML',
    'application/xml': 'XML',
    'text/x-markdown': 'Markdown',
    'text/x-python': 'Python',
    'text/rust': 'Rust',
    'text/x-csrc': 'C',
    'text/x-c++src': 'C++',
    'text/x-csharp': 'C#',
    'text/x-java': 'Java',
    'text/x-kotlin': 'Kotlin',
    'text/x-scala': 'Scala',
    'text/x-groovy': 'Groovy',
    'text/x-go': 'Go',
    'text/x-ruby': 'Ruby',
    'application/x-httpd-php': 'PHP',
    'text/x-lua': 'Lua',
    'application/x-powershell': 'PowerShell',
    'text/x-sh': 'Shell',
    'text/x-sql': 'SQL',
    'text/x-mysql': 'MySQL',
    'text/x-pgsql': 'PostgreSQL',
    'text/x-sqlite': 'SQLite',
    'text/x-mssql': 'SQL Server',
    'text/x-yaml': 'YAML',
    'text/x-toml': 'TOML',
    'text/x-ini': 'INI',
    'text/x-properties': 'Properties',
    'text/x-dockerfile': 'Dockerfile',
    'text/x-swift': 'Swift',
    'text/plain': 'Plain text',
  };

  const FENCE_BY_EXT = {
    js: 'js', mjs: 'js', cjs: 'js', jsx: 'jsx', json: 'json', ts: 'ts', tsx: 'tsx',
    css: 'css', scss: 'scss', less: 'less', html: 'html', htm: 'html', vue: 'vue', svelte: 'svelte',
    xml: 'xml', svg: 'xml', md: 'md', markdown: 'md', py: 'python', rs: 'rust', c: 'c', h: 'c',
    cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', cs: 'csharp', java: 'java', kt: 'kotlin',
    go: 'go', rb: 'ruby', php: 'php', lua: 'lua', ps1: 'powershell', sh: 'sh', bash: 'sh', zsh: 'sh',
    sql: 'sql', yml: 'yaml', yaml: 'yaml', toml: 'toml', ini: 'ini', swift: 'swift',
  };

  const PROSE_EXTS = new Set(['txt', 'text', 'log', 'rst', 'adoc', 'tex', 'md', 'markdown', 'mdx']);
  const RTL_RE = /[\u0590-\u05FF\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u08A0-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
  const LATIN_RE = /[A-Za-z\u00C0-\u024F]/;

  function fileName(path) {
    const text = String(path == null ? '' : path);
    const parts = text.split(/[\\/]+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1] : text;
  }

  function baseName(path) {
    return fileName(path);
  }

  function dirName(path) {
    const text = String(path == null ? '' : path);
    const index = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'));
    return index > 0 ? text.slice(0, index) : '';
  }

  function extOf(path) {
    const lower = fileName(path).toLowerCase();
    const dot = lower.lastIndexOf('.');
    return dot > 0 ? lower.slice(dot + 1) : '';
  }

  function mimeForPath(path) {
    const lower = fileName(path).toLowerCase();
    if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'text/x-dockerfile';
    if (lower === '.bashrc' || lower === '.zshrc' || lower === '.profile' || lower === '.bash_profile') {
      return 'text/x-sh';
    }
    if (lower === 'makefile' || lower === 'cmakelists.txt') return 'text/plain';
    return MIME_BY_EXT[extOf(path)] || 'text/plain';
  }

  function languageName(path) {
    return LABEL_BY_MIME[mimeForPath(path)] || 'Plain text';
  }

  function fenceLang(path) {
    const lower = fileName(path).toLowerCase();
    if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'dockerfile';
    return FENCE_BY_EXT[extOf(path)] || '';
  }

  function isProsePath(path) {
    const lower = fileName(path).toLowerCase();
    if (PROSE_EXTS.has(extOf(path))) return true;
    return !lower.includes('.') && !lower.startsWith('.');
  }

  function looksRtlText(sample) {
    let rtl = 0;
    let ltr = 0;
    for (const ch of String(sample || '')) {
      if (RTL_RE.test(ch)) rtl += 1;
      else if (LATIN_RE.test(ch)) ltr += 1;
    }
    return rtl > 0 && rtl >= Math.max(1, ltr);
  }

  // Code keeps a left-to-right base direction so punctuation and indentation sit
  // correctly; Persian text inside it still renders right-to-left through Unicode
  // bidi. Prose and plain text with mostly Persian/Arabic letters use an RTL base.
  function autoDirection(path, text) {
    if (!isProsePath(path)) return 'ltr';
    const sample = String(text || '').slice(0, 6000);
    return looksRtlText(sample) ? 'rtl' : 'ltr';
  }

  function normalizeDirectionPref(pref) {
    return pref === 'ltr' || pref === 'rtl' ? pref : 'auto';
  }

  function resolveDirection(pref, path, text) {
    const value = normalizeDirectionPref(pref);
    if (value !== 'auto') return value;
    return autoDirection(path, text);
  }

  function joinPath(root, rel) {
    const base = String(root == null ? '' : root).replace(/[\\/]+$/, '');
    const tail = String(rel == null ? '' : rel).replace(/^[\\/]+/, '');
    if (!base) return tail;
    if (!tail) return base;
    const useBackslash = base.includes('\\') || (!base.includes('/') && /^[A-Za-z]:/.test(base));
    return base + (useBackslash ? '\\' : '/') + (useBackslash ? tail.replace(/\//g, '\\') : tail.replace(/\\/g, '/'));
  }

  function relativeTo(root, path) {
    const r = String(root == null ? '' : root).replace(/\\/g, '/').replace(/\/+$/, '');
    const p = String(path == null ? '' : path).replace(/\\/g, '/');
    if (!r) return p;
    const rl = r.toLowerCase();
    const pl = p.toLowerCase();
    if (pl === rl) return '';
    if (pl.startsWith(rl + '/')) return p.slice(r.length + 1);
    return p;
  }

  function pathKey(path) {
    const raw = String(path == null ? '' : path);
    const normalized = raw.replace(/\\/g, '/').replace(/\/+$/, '');
    const windows = /^[A-Za-z]:\//.test(normalized) || /^\/\//.test(normalized) || raw.includes('\\');
    return windows ? normalized.toLowerCase() : normalized;
  }

  function quickScore(query, rel) {
    const q = String(query == null ? '' : query).trim().toLowerCase();
    const rawPath = String(rel == null ? '' : rel);
    if (!q) return 1;
    const p = rawPath.toLowerCase();
    const baseIndex = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1;
    const base = p.slice(baseIndex);
    let score = 0;
    if (base === q) score += 300;
    const inBase = base.indexOf(q);
    if (inBase === 0) score += 120 + Math.max(0, 50 - (base.length - q.length) * 3);
    else if (inBase > 0) score += Math.max(30, 90 - inBase);
    const inPath = p.indexOf(q);
    if (inPath >= 0) score += Math.max(10, 50 - inPath);

    let qi = 0;
    let streak = 0;
    let sub = 0;
    let last = -1;
    for (let i = 0; i < p.length && qi < q.length; i += 1) {
      if (p[i] === q[qi]) {
        qi += 1;
        streak += 1;
        sub += 5 + streak * 2;
        if (i === last + 1) sub += 4;
        if (i >= baseIndex) sub += 4;
        last = i;
      } else {
        streak = 0;
      }
    }
    if (qi < q.length) return 0;
    score += sub;
    score += Math.max(0, 24 - Math.min(24, rawPath.length / 5));
    return score;
  }

  function quickFilter(files, query, limit = 50) {
    const list = Array.isArray(files) ? files : [];
    const q = String(query == null ? '' : query).trim();
    if (!q) return list.slice(0, limit);
    const scored = [];
    for (const file of list) {
      if (typeof file !== 'string') continue;
      const score = quickScore(q, file);
      if (score > 0) scored.push({ file, score });
    }
    scored.sort((a, b) => b.score - a.score || a.file.length - b.file.length || a.file.localeCompare(b.file));
    return scored.slice(0, limit).map((item) => item.file);
  }

  function splitTextLines(value) {
    const text = String(value == null ? '' : value);
    if (!text) return [];
    const lines = text.split(/\r\n|\n|\r/);
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    return lines;
  }

  // Line diff for comparing a file on disk with unsaved editor text. Returns
  // ordered operations with 1-based line numbers for both sides.
  function diffLines(oldText, newText) {
    const a = splitTextLines(oldText);
    const b = splitTextLines(newText);
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
    let endA = a.length;
    let endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
      endA -= 1;
      endB -= 1;
    }
    const ops = [];
    for (let i = 0; i < start; i += 1) {
      ops.push({ type: 'same', text: a[i], oldLine: i + 1, newLine: i + 1 });
    }
    const midA = a.slice(start, endA);
    const midB = b.slice(start, endB);
    const n = midA.length;
    const m = midB.length;
    if (n === 0) {
      for (let j = 0; j < m; j += 1) {
        ops.push({ type: 'add', text: midB[j], oldLine: null, newLine: start + j + 1 });
      }
    } else if (m === 0) {
      for (let i = 0; i < n; i += 1) {
        ops.push({ type: 'del', text: midA[i], oldLine: start + i + 1, newLine: null });
      }
    } else if (n * m > 1000000) {
      for (let i = 0; i < n; i += 1) {
        ops.push({ type: 'del', text: midA[i], oldLine: start + i + 1, newLine: null });
      }
      for (let j = 0; j < m; j += 1) {
        ops.push({ type: 'add', text: midB[j], oldLine: null, newLine: start + j + 1 });
      }
    } else {
      const width = m + 1;
      const table = new Uint32Array((n + 1) * width);
      for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
          table[i * width + j] = midA[i] === midB[j]
            ? table[(i + 1) * width + (j + 1)] + 1
            : Math.max(table[(i + 1) * width + j], table[i * width + (j + 1)]);
        }
      }
      let i = 0;
      let j = 0;
      while (i < n && j < m) {
        if (midA[i] === midB[j]) {
          ops.push({ type: 'same', text: midA[i], oldLine: start + i + 1, newLine: start + j + 1 });
          i += 1;
          j += 1;
        } else if (table[(i + 1) * width + j] >= table[i * width + (j + 1)]) {
          ops.push({ type: 'del', text: midA[i], oldLine: start + i + 1, newLine: null });
          i += 1;
        } else {
          ops.push({ type: 'add', text: midB[j], oldLine: null, newLine: start + j + 1 });
          j += 1;
        }
      }
      while (i < n) {
        ops.push({ type: 'del', text: midA[i], oldLine: start + i + 1, newLine: null });
        i += 1;
      }
      while (j < m) {
        ops.push({ type: 'add', text: midB[j], oldLine: null, newLine: start + j + 1 });
        j += 1;
      }
    }
    const suffixLen = a.length - endA;
    for (let i = 0; i < suffixLen; i += 1) {
      const oldLine = endA + i + 1;
      const newLine = endB + i + 1;
      ops.push({ type: 'same', text: a[endA + i], oldLine, newLine });
    }
    return ops;
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function taskReference(ref, maxLen = 4000) {
    const safe = ref && typeof ref === 'object' ? ref : {};
    const file = String(safe.rel || safe.file || '').trim();
    const start = Math.max(1, Math.floor(Number(safe.startLine) || 1));
    const end = Math.max(start, Math.floor(Number(safe.endLine) || start));
    const range = start === end ? `line ${start}` : `lines ${start}\u2013${end}`;
    const header = `Editor reference: ${file} (${range})`;
    const fence = '```';
    const lang = fenceLang(file);
    const body = String(safe.text == null ? '' : safe.text).replace(/\r\n/g, '\n');
    const full = header + '\n' + fence + lang + '\n' + body + '\n' + fence;
    if (full.length <= maxLen) return full;
    const overhead = header.length + 1 + fence.length + lang.length + 2 + fence.length;
    const room = maxLen - overhead - 2;
    if (room >= 0) {
      const cut = body.slice(0, room) + '\n\u2026';
      const out = header + '\n' + fence + lang + '\n' + cut + '\n' + fence;
      if (out.length <= maxLen) return out;
    }
    return full.slice(0, Math.max(0, maxLen));
  }

  function appendTaskReference(desc, ref, maxLen = 4000) {
    const base = String(desc == null ? '' : desc).trimEnd();
    if (!base) return taskReference(ref, maxLen);
    const separator = '\n\n';
    const room = maxLen - base.length - separator.length;
    if (room < 60) return (base + separator + taskReference(ref, maxLen)).slice(0, maxLen);
    const snippet = taskReference(ref, room);
    return (base + separator + snippet).slice(0, maxLen);
  }

  // ---------------------------------------------------------------------------
  // Language server helpers (pure: safe to test without the bridge)
  // ---------------------------------------------------------------------------

  const JS_TS_EXTS = new Set(['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts']);
  const COMPLETION_KINDS = {
    1: 'Text', 2: 'Method', 3: 'Function', 4: 'Constructor', 5: 'Field', 6: 'Variable',
    7: 'Class', 8: 'Interface', 9: 'Module', 10: 'Property', 11: 'Unit', 12: 'Value',
    13: 'Enum', 14: 'Keyword', 15: 'Snippet', 16: 'Color', 17: 'File', 18: 'Reference',
    19: 'Folder', 20: 'Enum member', 21: 'Constant', 22: 'Struct', 23: 'Event',
    24: 'Operator', 25: 'Type parameter',
  };

  function lspLanguageForPath(path) {
    const ext = extOf(path);
    if (ext === 'rs') return 'rust';
    if (JS_TS_EXTS.has(ext)) return 'typescript';
    return null;
  }

  function lspLanguageIdForPath(path) {
    const ext = extOf(path);
    if (ext === 'rs') return 'rust';
    if (ext === 'tsx') return 'typescriptreact';
    if (ext === 'jsx') return 'javascriptreact';
    if (ext === 'ts' || ext === 'mts' || ext === 'cts') return 'typescript';
    if (JS_TS_EXTS.has(ext)) return 'javascript';
    return 'plaintext';
  }

  function lspServerName(language) {
    if (language === 'rust') return 'rust-analyzer';
    if (language === 'typescript') return 'typescript-language-server';
    return '';
  }

  function completionKindLabel(kind) {
    return COMPLETION_KINDS[Number(kind) || 0] || '';
  }

  function uriToPath(uri) {
    const text = String(uri == null ? '' : uri);
    if (!/^file:\/\//i.test(text)) return text;
    let rest = text.slice(7);
    const cut = rest.search(/[?#]/);
    if (cut >= 0) rest = rest.slice(0, cut);
    try {
      rest = decodeURIComponent(rest);
    } catch (err) {
      // Leave malformed escapes as they came in.
    }
    if (/^\/[A-Za-z]:[\\/]/.test(rest)) rest = rest.slice(1);
    else if (!rest.startsWith('/')) rest = '//' + rest;
    return rest;
  }

  function normalizeLocations(result) {
    const out = [];
    const visit = (value) => {
      if (!value || typeof value !== 'object') return;
      if (Array.isArray(value)) {
        for (const item of value) visit(item);
        return;
      }
      if (value.location) {
        visit(value.location);
        return;
      }
      const uri = value.targetUri || value.uri;
      const range = value.targetSelectionRange || value.targetRange || value.range;
      if (!uri || !range || !range.start) return;
      const line = Math.max(0, Math.floor(Number(range.start.line) || 0));
      const character = Math.max(0, Math.floor(Number(range.start.character) || 0));
      out.push({ uri: String(uri), path: uriToPath(uri), line, character });
    };
    visit(result);
    const seen = new Set();
    const unique = [];
    for (const item of out) {
      const key = item.uri + '|' + item.line + ':' + item.character;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(item);
    }
    return unique;
  }

  const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
  }

  function markdownInlineToHtml(text) {
    const chunks = escapeHtml(text).split(/(`[^`\n]+`)/g);
    return chunks.map((chunk) => {
      if (chunk.length >= 2 && chunk.startsWith('`') && chunk.endsWith('`')) {
        return '<code>' + chunk.slice(1, -1) + '</code>';
      }
      return chunk
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
        .replace(/\n/g, '<br>');
    }).join('');
  }

  function markdownToHtml(text) {
    const source = String(text == null ? '' : text);
    const parts = [];
    const fence = /```([^\n`]*)\n?([\s\S]*?)```/g;
    let last = 0;
    let match;
    while ((match = fence.exec(source))) {
      if (match.index > last) parts.push(markdownInlineToHtml(source.slice(last, match.index)));
      const lang = match[1].trim().split(/\s+/)[0] || '';
      parts.push('<pre class="lsp-code"' + (lang ? ' data-lang="' + escapeHtml(lang) + '"' : '') + '><code>'
        + escapeHtml(match[2].replace(/\n$/, '')) + '</code></pre>');
      last = fence.lastIndex;
    }
    if (last < source.length) parts.push(markdownInlineToHtml(source.slice(last)));
    return parts.join('');
  }

  function normalizeHover(result) {
    if (!result || typeof result !== 'object') return null;
    const parts = [];
    const add = (contents) => {
      if (contents == null) return;
      if (typeof contents === 'string') {
        parts.push({ kind: 'markdown', value: contents });
        return;
      }
      if (Array.isArray(contents)) {
        for (const entry of contents) add(entry);
        return;
      }
      if (typeof contents === 'object' && typeof contents.value === 'string') {
        if (typeof contents.language === 'string' && contents.language) {
          parts.push({ kind: 'code', value: contents.value });
        } else {
          parts.push({ kind: contents.kind === 'plaintext' ? 'plaintext' : 'markdown', value: contents.value });
        }
      }
    };
    add(result.contents);
    if (!parts.length) return null;
    let html = '';
    let plain = '';
    for (const part of parts) {
      if (part.kind === 'code') {
        html += '<pre class="lsp-code"><code>' + escapeHtml(part.value) + '</code></pre>';
        plain += part.value + '\n';
      } else if (part.kind === 'plaintext') {
        html += '<pre class="lsp-plain">' + escapeHtml(part.value) + '</pre>';
        plain += part.value + '\n';
      } else {
        html += markdownToHtml(part.value);
        plain += part.value + '\n';
      }
    }
    if (!html.trim()) return null;
    return { html: html.trim(), text: plain.trim() };
  }

  function snippetToText(value) {
    let out = String(value == null ? '' : value);
    out = out.replace(/\$\{\d+\|([^,}]*)(?:,[^}]*)?\}/g, '$1');
    out = out.replace(/\$\{\d+:([^}]*)\}/g, '$1');
    out = out.replace(/\$\{\d+\}/g, '');
    out = out.replace(/\$\d+/g, '');
    out = out.replace(/\\([\\$}])/g, '$1');
    return out;
  }

  function documentationText(doc) {
    if (!doc) return '';
    if (typeof doc === 'string') return doc;
    if (typeof doc === 'object' && typeof doc.value === 'string') return doc.value;
    return '';
  }

  function normalizeCompletions(result) {
    const raw = Array.isArray(result)
      ? result
      : (result && Array.isArray(result.items) ? result.items : []);
    const out = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const label = typeof item.label === 'string' ? item.label : '';
      if (!label) continue;
      if (out.length >= 1000) break;
      let insertText = typeof item.insertText === 'string' ? item.insertText : label;
      let edit = null;
      if (item.textEdit && typeof item.textEdit === 'object') {
        const textEdit = item.textEdit;
        if (typeof textEdit.newText === 'string') insertText = textEdit.newText;
        const range = textEdit.range || textEdit.replace || textEdit.insert;
        if (range && range.start && range.end) {
          edit = {
            range: {
              start: {
                line: Math.max(0, Math.floor(Number(range.start.line) || 0)),
                character: Math.max(0, Math.floor(Number(range.start.character) || 0)),
              },
              end: {
                line: Math.max(0, Math.floor(Number(range.end.line) || 0)),
                character: Math.max(0, Math.floor(Number(range.end.character) || 0)),
              },
            },
            newText: insertText,
          };
        }
      }
      if (Number(item.insertTextFormat) === 2 || insertText.includes('${') || /\$\d/.test(insertText)) {
        insertText = snippetToText(insertText);
        if (edit) edit.newText = insertText;
      }
      const detail = typeof item.detail === 'string'
        ? item.detail
        : (item.labelDetails && typeof item.labelDetails.description === 'string' ? item.labelDetails.description : '');
      out.push({
        label,
        kind: Number(item.kind) || 0,
        detail,
        documentation: documentationText(item.documentation),
        insertText,
        filterText: typeof item.filterText === 'string' ? item.filterText : label,
        sortText: typeof item.sortText === 'string' ? item.sortText : label,
        edit,
      });
    }
    out.sort((a, b) => String(a.sortText).localeCompare(String(b.sortText)) || a.label.localeCompare(b.label));
    return out;
  }

  function normalizeDiagnostics(payload) {
    const raw = Array.isArray(payload)
      ? payload
      : (payload && Array.isArray(payload.diagnostics) ? payload.diagnostics : []);
    const uri = payload && typeof payload === 'object' && typeof payload.uri === 'string' ? payload.uri : '';
    const path = uriToPath(uri);
    const diagnostics = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const range = item.range && typeof item.range === 'object' ? item.range : {};
      const start = range.start || {};
      const end = range.end || {};
      const severity = Number(item.severity);
      const code = item.code;
      diagnostics.push({
        uri,
        path,
        line: Math.max(0, Math.floor(Number(start.line) || 0)),
        character: Math.max(0, Math.floor(Number(start.character) || 0)),
        endLine: Math.max(0, Math.floor(Number(end.line) || 0)),
        endCharacter: Math.max(0, Math.floor(Number(end.character) || 0)),
        severity: severity >= 1 && severity <= 4 ? severity : 1,
        message: typeof item.message === 'string' && item.message ? item.message : 'Problem reported',
        source: typeof item.source === 'string' ? item.source : '',
        code: typeof code === 'string' || typeof code === 'number' ? String(code) : '',
      });
    }
    return { uri, path, diagnostics };
  }

  function normalizeTextEdits(result) {
    if (!Array.isArray(result)) return [];
    const edits = [];
    for (const edit of result) {
      if (!edit || typeof edit !== 'object' || !edit.range || edit.newText == null) continue;
      const start = edit.range.start || {};
      const end = edit.range.end || {};
      edits.push({
        range: {
          start: {
            line: Math.max(0, Math.floor(Number(start.line) || 0)),
            character: Math.max(0, Math.floor(Number(start.character) || 0)),
          },
          end: {
            line: Math.max(0, Math.floor(Number(end.line) || 0)),
            character: Math.max(0, Math.floor(Number(end.character) || 0)),
          },
        },
        newText: String(edit.newText),
      });
    }
    return edits;
  }

  function workspaceEdits(edit) {
    if (!edit || typeof edit !== 'object') return [];
    const files = new Map();
    const add = (uri, edits) => {
      if (typeof uri !== 'string' || !uri) return;
      const normalized = normalizeTextEdits(edits);
      if (!normalized.length) return;
      const path = uriToPath(uri);
      const key = pathKey(path);
      if (!files.has(key)) files.set(key, { uri, path, edits: [] });
      files.get(key).edits.push(...normalized);
    };
    let fromDocumentChanges = false;
    if (Array.isArray(edit.documentChanges)) {
      for (const change of edit.documentChanges) {
        if (change && change.textDocument && Array.isArray(change.edits)) {
          add(change.textDocument.uri, change.edits);
          fromDocumentChanges = true;
        }
      }
    }
    if (!fromDocumentChanges && edit.changes && typeof edit.changes === 'object') {
      for (const [uri, edits] of Object.entries(edit.changes)) add(uri, edits);
    }
    return Array.from(files.values());
  }

  function lineStarts(text) {
    const starts = [0];
    for (let i = 0; i < text.length; i += 1) {
      if (text.charCodeAt(i) === 10) starts.push(i + 1);
    }
    return starts;
  }

  function positionToOffset(text, starts, line, character) {
    const lineIndex = Math.max(0, Math.min(starts.length - 1, Math.floor(Number(line) || 0)));
    const start = starts[lineIndex];
    let end = lineIndex + 1 < starts.length ? starts[lineIndex + 1] - 1 : text.length;
    if (end > start && text.charCodeAt(end - 1) === 13) end -= 1;
    return Math.min(end, start + Math.max(0, Math.floor(Number(character) || 0)));
  }

  function applyTextEdits(text, edits) {
    const source = String(text == null ? '' : text);
    const normalized = (Array.isArray(edits) ? edits : []).filter((edit) => edit && edit.range && edit.newText != null);
    const ordered = normalized.slice().sort((a, b) => {
      const aStart = a.range.start || {};
      const bStart = b.range.start || {};
      return (Number(bStart.line) || 0) - (Number(aStart.line) || 0)
        || (Number(bStart.character) || 0) - (Number(aStart.character) || 0);
    });
    let output = source;
    const starts = lineStarts(output);
    for (const edit of ordered) {
      const range = edit.range;
      const from = positionToOffset(output, starts, range.start && range.start.line, range.start && range.start.character);
      const to = positionToOffset(output, starts, range.end && range.end.line, range.end && range.end.character);
      if (to < from) continue;
      output = output.slice(0, from) + String(edit.newText) + output.slice(to);
    }
    return output;
  }

  N.editorCore = {
    fileName,
    baseName,
    dirName,
    extOf,
    mimeForPath,
    languageName,
    fenceLang,
    isProsePath,
    looksRtlText,
    autoDirection,
    normalizeDirectionPref,
    resolveDirection,
    joinPath,
    relativeTo,
    pathKey,
    quickScore,
    quickFilter,
    diffLines,
    formatBytes,
    taskReference,
    appendTaskReference,
    lspLanguageForPath,
    lspLanguageIdForPath,
    lspServerName,
    completionKindLabel,
    uriToPath,
    normalizeLocations,
    escapeHtml,
    markdownToHtml,
    normalizeHover,
    snippetToText,
    normalizeCompletions,
    normalizeDiagnostics,
    normalizeTextEdits,
    workspaceEdits,
    applyTextEdits,
  };
})();
