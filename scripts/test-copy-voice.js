#!/usr/bin/env node
// One voice for notices, banners and empty states (rules in the header of constants/copy.ts).
// Lints every string exported from constants/copy.ts, then checks the call sites read from it.
// Also guards hardcoded text (section further down); `--write-baseline` lowers scripts/i18n-baseline.json.
// Needs Node 22.18+ (runs the TypeScript source directly via type stripping).

process.removeAllListeners('warning');

const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failed++;
    console.error(`  FAIL ${name}${extra ? ` (${extra})` : ''}`);
  }
}

const words = (s) => s.trim().split(/\s+/).filter(Boolean);

/** Collects { path, kind, text } for every string under a group, calling functions with a sample. */
function collect(node, trail, kind, out) {
  if (typeof node === 'function') return collect(node('3', '3', '3'), trail, kind, out);
  if (typeof node === 'string') {
    out.push({ path: trail.join('.'), kind, text: node });
    return;
  }
  for (const [k, v] of Object.entries(node)) {
    const next = [...trail, k];
    // title and body keys decide the kind inside banners and empty states.
    const sub = k === 'title' || k === 'body' ? `${kind}.${k}` : kind;
    collect(v, next, sub, out);
  }
}

function universalProblems(text, acronyms, proper, glossary) {
  const p = [];
  if (/!/.test(text)) p.push('has "!"');
  if (/successfully/i.test(text)) p.push('says "successfully"');
  if (/\b(oops|uh[ -]?oh)\b/i.test(text)) p.push('says oops/uh oh');
  if (/^\s*error\s*:/i.test(text)) p.push('starts with "Error:"');
  if (/\p{Extended_Pictographic}/u.test(text)) p.push('has an emoji');
  if (/…|\.\.\./.test(text)) p.push('has an ellipsis');
  if (/\b(could not|cannot|please)\b|^(unable to|failed to)\b/i.test(text)) p.push('uses a banned phrase (use Couldn\'t / Can\'t, no please)');
  if (/\s{2,}/.test(text) || text !== text.trim()) p.push('has stray spaces');
  if (!/^[A-Z.0-9]/.test(text)) p.push('does not start with a capital');
  const noQuotes = text.replace(/"[^"]*"/g, '');
  for (const w of noQuotes.match(/[A-Za-z][A-Za-z'-]*/g) ?? []) {
    if (w.length > 1 && w === w.toUpperCase() && /[A-Z]{2}/.test(w) && !acronyms.includes(w)) p.push(`ALL CAPS word "${w}"`);
  }
  // Sentence case: after the first word of a sentence, no capitalised word unless it is a proper word.
  for (const sentence of noQuotes.split(/(?<=[.?])\s+/)) {
    for (const w of words(sentence).slice(1)) {
      const bare = w.replace(/[^A-Za-z'-]/g, '');
      if (/^[A-Z][a-z]/.test(bare) && !proper.includes(bare)) p.push(`Title Case word "${bare}"`);
    }
  }
  for (const [term, g] of Object.entries(glossary)) {
    for (const re of g.avoid) if (re.test(text)) p.push(`glossary: use "${g.use}" (matched ${re})`);
  }
  return p;
}

// ---------------------------------------------------------------------------------------------
// Hardcoded text guardrail. Text a person can read belongs in a copy file (TypeScript) or in
// res/values/strings.xml (Kotlin), so it can be translated. This is a speed bump, not proof:
// `const t = 'Speed limit'; <Text>{t}</Text>` gets past it. Counts per file live in
// scripts/i18n-baseline.json and may only go down.
// ---------------------------------------------------------------------------------------------

const ts = require('typescript');

const BASELINE_FILE = path.join(root, 'scripts/i18n-baseline.json');
const KT_ROOT = 'modules/maglev-engine/android/src/main/java';
const TS_DIRS = ['app', 'components', 'context', 'utils', 'constants'];
// Only these folders are checked for loose text; constants/ is checked for copy files alone.
const TEXT_DIRS = ['app', 'components', 'context', 'utils'];

// Props that always hold text a person reads.
const TEXT_PROPS = new Set(['title', 'label', 'subtitle', 'caption', 'description', 'placeholder', 'accessibilityLabel', 'accessibilityHint', 'actionLabel', 'confirmLabel', 'cancelLabel', 'submitLabel']);
// Props that are text only on these components.
const GENERIC_PROPS = new Set(['message', 'text', 'body', 'hint', 'value']);
const TEXT_COMPONENTS = new Set(['showNotice', 'Banner', 'EmptyBlock', 'ListRow', 'Sheet', 'Dialog']);
const OBJECT_KEYS = new Set(['title', 'label', 'subtitle', 'description', 'message', 'body']);
// Exported copy objects that are not shown to people.
const UNSHOWN_TREES = new Set(['glossary', 'ACRONYMS', 'PROPER_WORDS']);

const hasWord = (s) => /[A-Za-z]{2}/.test(s);
// "// i18n-ok: reason" (or the block-comment form, for JSX). The reason is required.
const OK_LINE = /(?:\/\/|\/\*)\s*i18n-ok:\s*[^\s*/}]/;
const OK_EMPTY = /i18n-ok:\s*(?:\*\/)?\s*\}?\s*$/;

function isCopyFile(rel) {
  return /^(constants|utils)\//.test(rel) && /(^|\/)([A-Za-z0-9]*Copy|copy)\.tsx?$/.test(rel);
}

function isSkippedTs(rel) {
  return rel.startsWith('utils/i18n/') || rel.startsWith('utils/assistant/') || /\.generated\.tsx?$/.test(rel);
}

function lineOf(sf, pos) {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

/** Text-bearing literals reachable from an expression: strings, templates and their conditional branches. */
function textLiterals(e, out = []) {
  if (!e) return out;
  switch (e.kind) {
    case ts.SyntaxKind.StringLiteral:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
      out.push({ node: e, text: e.text });
      break;
    case ts.SyntaxKind.TemplateExpression:
      out.push({ node: e, text: e.head.text + e.templateSpans.map((s) => '\u0001' + s.literal.text).join('') });
      break;
    case ts.SyntaxKind.ParenthesizedExpression:
    case ts.SyntaxKind.AsExpression:
    case ts.SyntaxKind.SatisfiesExpression:
    case ts.SyntaxKind.NonNullExpression:
      textLiterals(e.expression, out);
      break;
    case ts.SyntaxKind.ConditionalExpression:
      textLiterals(e.whenTrue, out);
      textLiterals(e.whenFalse, out);
      break;
    case ts.SyntaxKind.BinaryExpression: {
      const k = e.operatorToken.kind;
      if (k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken || k === ts.SyntaxKind.AmpersandAmpersandToken || k === ts.SyntaxKind.PlusToken) {
        textLiterals(e.left, out);
        textLiterals(e.right, out);
      }
      break;
    }
    default:
  }
  return out;
}

const isOne = (n) => n && n.kind === ts.SyntaxKind.NumericLiteral && n.text === '1';
const COMPARES = new Set([ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.LessThanToken, ts.SyntaxKind.GreaterThanEqualsToken, ts.SyntaxKind.LessThanEqualsToken]);
const isPlain = (n) => n.kind === ts.SyntaxKind.StringLiteral || n.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral;

/** Findings for one TypeScript file: [{ line, endLine, text, rule }] before the escape hatch. */
function scanTs(source, file, copy) {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found = [];
  const seen = new Set();
  const add = (node, text, rule) => found.push({ line: lineOf(sf, node.getStart(sf)), endLine: lineOf(sf, node.end), text: text.replace(/\u0001/g, '${…}').replace(/\s+/g, ' ').trim().slice(0, 80), rule });
  const addLiterals = (e, rule, accept = () => true) => {
    for (const l of textLiterals(e)) {
      if (seen.has(l.node.pos) || !hasWord(l.text.replace(/\u0001/g, ' ')) || !accept(l.text)) continue;
      seen.add(l.node.pos);
      add(l.node, l.text, rule);
    }
  };

  // Pass 1: plural ternaries, so their branches are not counted a second time as plain text.
  const pluralPass = (node) => {
    if (!copy && ts.isConditionalExpression(node)) {
      const c = node.condition;
      const cond = ts.isBinaryExpression(c) && COMPARES.has(c.operatorToken.kind) && (isOne(c.left) || isOne(c.right));
      const t = ts.isParenthesizedExpression(node.whenTrue) ? node.whenTrue.expression : node.whenTrue;
      const f = ts.isParenthesizedExpression(node.whenFalse) ? node.whenFalse.expression : node.whenFalse;
      if (cond && isPlain(t) && isPlain(f) && hasWord(t.text) && hasWord(f.text)) {
        seen.add(t.pos);
        seen.add(f.pos);
        add(node, `${t.text} / ${f.text}`, 'plural ternary');
      }
    }
    ts.forEachChild(node, pluralPass);
  };
  pluralPass(sf);

  const visit = (node) => {
    // Locale in formatting: toLocale* and Intl.* belong to utils/i18n and constants/format.ts only.
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const callee = node.expression;
      if (/^toLocale(String|DateString|TimeString)$/.test(callee.name.text)) add(node, `.${callee.name.text}(…)`, 'locale');
      else if (ts.isIdentifier(callee.expression) && callee.expression.text === 'Intl') add(node, `Intl.${callee.name.text}(…)`, 'locale');
    }
    if (ts.isNewExpression(node) && ts.isPropertyAccessExpression(node.expression) && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Intl') {
      add(node, `new Intl.${node.expression.name.text}(…)`, 'locale');
    }

    if (copy) {
      // A sentence built from pieces cannot be translated as one message.
      if (ts.isTemplateExpression(node) && hasWord([node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join(' '))) {
        add(node, node.getText(sf), 'sentence built with a template literal');
        return;
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        const parts = [];
        (function flat(n) {
          if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
            flat(n.left);
            flat(n.right);
          } else parts.push(n);
        })(node);
        const words = parts.filter((p) => isPlain(p) && hasWord(p.text));
        if (words.length && parts.some((p) => !isPlain(p))) {
          add(node, node.getText(sf), 'sentence built with +');
          return;
        }
      }
      ts.forEachChild(node, visit);
      return;
    }

    if (ts.isJsxText(node)) {
      if (hasWord(node.text.replace(/&#?\w+;/g, ' '))) add(node, node.text, 'JSX text');
    } else if (ts.isJsxExpression(node) && node.expression && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
      addLiterals(node.expression, 'JSX text');
    } else if (ts.isJsxAttribute(node) && ts.isIdentifier(node.name) && node.initializer) {
      const name = node.name.text;
      const tag = ts.isJsxOpeningLikeElement(node.parent.parent) ? node.parent.parent.tagName.getText(sf) : '';
      if (TEXT_PROPS.has(name) || (GENERIC_PROPS.has(name) && TEXT_COMPONENTS.has(tag))) {
        const init = node.initializer;
        addLiterals(ts.isJsxExpression(init) ? init.expression : init, `prop ${name}`);
      }
    } else if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && OBJECT_KEYS.has(node.name.text)) {
      // A code like 'mkv' or 'DISK_FULL' has no space and no final period; text does.
      addLiterals(node.initializer, `key ${node.name.text}`, (t) => /\s/.test(t.trim()) || /\.$/.test(t.trim()));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  if (copy) {
    // Every exported copy tree goes through defineCopy so it gets keys and can be translated.
    for (const st of sf.statements) {
      if (!ts.isVariableStatement(st) || !st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      for (const d of st.declarationList.declarations) {
        let init = d.initializer;
        while (init && (ts.isAsExpression(init) || ts.isSatisfiesExpression(init) || ts.isParenthesizedExpression(init))) init = init.expression;
        if (!init || !(ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init))) continue;
        if (ts.isIdentifier(d.name) && UNSHOWN_TREES.has(d.name.text)) continue;
        let text = false;
        (function look(n) {
          if (!text && isPlain(n) && hasWord(n.text)) text = true;
          if (!text && ts.isTemplateExpression(n)) text = true;
          if (!text) ts.forEachChild(n, look);
        })(init);
        if (text) add(d, `${d.name.getText(sf)} is not wrapped in defineCopy`, 'copy tree not wrapped');
      }
    }
  }
  return found;
}

// ---- Kotlin: regex based, narrower than the TypeScript check -------------------------------

/** Masks comments and string contents (same length), and lists the string literals with their text. */
function ktTokenize(src) {
  const lits = [];
  let masked = '';
  let i = 0;
  const n = src.length;
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      let j = src.indexOf('\n', i);
      if (j < 0) j = n;
      masked += ' '.repeat(j - i);
      i = j;
    } else if (c === '/' && d === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth) {
        if (src[j] === '/' && src[j + 1] === '*') (depth++, (j += 2));
        else if (src[j] === '*' && src[j + 1] === '/') (depth--, (j += 2));
        else j++;
      }
      masked += blank(src.slice(i, j));
      i = j;
    } else if (src.startsWith('"""', i)) {
      let j = src.indexOf('"""', i + 3);
      j = j < 0 ? n : j + 3;
      lits.push({ start: i, end: j, text: src.slice(i + 3, Math.max(i + 3, j - 3)) });
      masked += '"' + blank(src.slice(i + 1, j - 1)).replace(/ /g, 'S') + '"';
      i = j;
    } else if (c === '"') {
      let j = i + 1;
      let depth = 0;
      while (j < n) {
        const ch = src[j];
        if (ch === '\\') {
          j += 2;
          continue;
        }
        if (depth === 0 && ch === '"') break;
        if (ch === '$' && src[j + 1] === '{') {
          depth++;
          j += 2;
          continue;
        }
        if (depth > 0) {
          if (ch === '{') depth++;
          else if (ch === '}') depth--;
          else if (ch === '"') {
            j++;
            while (j < n && src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
          }
        }
        j++;
      }
      j = Math.min(j + 1, n);
      lits.push({ start: i, end: j, text: src.slice(i + 1, j - 1) });
      masked += '"' + 'S'.repeat(Math.max(0, j - i - 2)) + '"';
      i = j;
    } else if (c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== "'" && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
      j = Math.min(j + 1, n);
      masked += "'" + 'C'.repeat(Math.max(0, j - i - 2)) + "'";
      i = j;
    } else {
      masked += c;
      i++;
    }
  }
  return { masked, lits };
}

/** Index just past the ")" matching the "(" at `open` in masked source. */
function closeParen(masked, open) {
  let depth = 0;
  for (let i = open; i < masked.length; i++) {
    if (masked[i] === '(') depth++;
    else if (masked[i] === ')' && --depth === 0) return i + 1;
  }
  return masked.length;
}

// A string that is a code, a key, an action name or a constant, not a sentence.
function ktCodeLike(t) {
  const s = t.trim();
  return !/\s/.test(s) && (/^[a-z][\w.:/${}-]*$/.test(s) || /^[A-Z0-9_]+$/.test(s) || /^[A-Z][A-Za-z0-9]*(-[A-Za-z0-9]+)+$/.test(s));
}
function ktTextual(t) {
  const bare = t.replace(/\$\{[^}]*\}|\$[A-Za-z_]\w*|%\d*\$?[a-zA-Z%]|\\[ntr"\\$']/g, ' ');
  return hasWord(bare) && !ktCodeLike(t);
}

const KT_CALLS = /\b(?:Toast\.makeText|setContentTitle|setContentText|setSubText|setTicker|bigText|setBigContentTitle|addAction|NotificationChannel|setText|setContentDescription)\s*\(/g;

function scanKt(src) {
  const { masked, lits } = ktTokenize(src);
  const lineAt = (pos) => src.slice(0, pos).split('\n').length;
  const found = [];
  const used = new Set();
  const add = (pos, endPos, text, rule) => found.push({ line: lineAt(pos), endLine: lineAt(endPos), text: text.replace(/\s+/g, ' ').trim().slice(0, 80), rule });

  for (const m of masked.matchAll(KT_CALLS)) {
    const open = m.index + m[0].length - 1;
    const end = closeParen(masked, open);
    const inside = lits.filter((l) => l.start > open && l.start < end);
    const text = inside.find((l) => ktTextual(l.text));
    if (!text) continue;
    inside.forEach((l) => used.add(l.start));
    add(m.index, end, text.text, 'notification or UI text call');
  }
  for (const m of masked.matchAll(/\.description\s*=(?!=)\s*/g)) {
    const p = m.index + m[0].length;
    const l = lits.find((x) => x.start === p);
    if (l && ktTextual(l.text)) {
      used.add(l.start);
      add(m.index, l.end, l.text, '.description =');
    }
  }

  // Files that exist to hold or show text: every sentence in them counts.
  const textFile = /\bimport\s+[\w.]*NotificationCompat\b/.test(masked) || /\bclass\s+\w+[^{=]*:\s*[^{=]*\b\w*Activity\b/.test(masked) || /\bobject\s+\w*(?:Text|Notices|Messages|Copy|Strings)\b/.test(masked);
  if (textFile) {
    for (const l of lits) {
      if (used.has(l.start) || !ktTextual(l.text)) continue;
      const ls = masked.lastIndexOf('\n', l.start) + 1;
      let le = masked.indexOf('\n', l.end);
      if (le < 0) le = masked.length;
      const before = masked.slice(ls, l.start);
      const after = masked.slice(l.end, le);
      // Logs, exceptions and `when` keys are not text.
      if (/\b(?:Log\.\w+|throw|require|check|error|TAG)\b|Exception\s*\(|@\w+\(\s*$/.test(before)) continue;
      if (/^[\s,"S]*->/.test(after)) continue;
      add(l.start, l.end, l.text, 'text in a text file');
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

// ---- strings.xml ---------------------------------------------------------------------------

// Flags, width and precision (`%1$.1f`, `%1$02d`) only shape the text, so only the argument number and type are compared.
const fmtArgs = (s) => [...s.replace(/%%/g, '').matchAll(/%(\d+\$)?[-#+ 0,(]*\d*(?:\.\d+)?([a-zA-Z])/g)].map((m) => `%${m[1] || ''}${m[2]}`).sort().join(' ');
const unesc = (s) => s.replace(/<!\[CDATA\[|\]\]>/g, '');

/** Problems in one strings.xml: unbalanced tags, and format arguments that differ between plural items. */
function stringsXmlProblems(xml) {
  const problems = [];
  const stack = [];
  for (const m of xml.replace(/<!--[\s\S]*?-->/g, '').replace(/<\?[\s\S]*?\?>/g, '').matchAll(/<(\/?)([A-Za-z][\w-]*)([^>]*?)(\/?)>/g)) {
    if (m[4]) continue;
    if (!m[1]) stack.push(m[2]);
    else if (stack.pop() !== m[2]) problems.push(`unbalanced </${m[2]}>`);
  }
  if (stack.length) problems.push(`unclosed <${stack[stack.length - 1]}>`);
  for (const m of xml.matchAll(/<plurals\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/plurals>/g)) {
    const sets = [...m[2].matchAll(/<item[^>]*>([\s\S]*?)<\/item>/g)].map((i) => fmtArgs(unesc(i[1])));
    if (new Set(sets).size > 1) problems.push(`plurals ${m[1]}: items use different arguments`);
  }
  return problems;
}

function stringNames(xml) {
  const out = { string: new Map(), plurals: new Map() };
  for (const m of xml.matchAll(/<string\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/string>/g)) out.string.set(m[1], fmtArgs(unesc(m[2])));
  for (const m of xml.matchAll(/<plurals\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/plurals>/g)) {
    const first = /<item[^>]*>([\s\S]*?)<\/item>/.exec(m[2]);
    out.plurals.set(m[1], first ? fmtArgs(unesc(first[1])) : '');
  }
  return out;
}

// ---- file walking and the baseline ---------------------------------------------------------

function walk(dir, exts, out = []) {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) return out;
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && e.name !== 'build') walk(rel, exts, out);
    } else if (exts.some((x) => e.name.endsWith(x))) out.push(rel);
  }
  return out;
}

/** { file: findings[] } for every checked file, after the escape hatch. */
function scanRepo() {
  const result = {};
  const badOk = [];
  const apply = (rel, source, list) => {
    const lines = source.split('\n');
    lines.forEach((ln, i) => {
      if (OK_EMPTY.test(ln) && !OK_LINE.test(ln)) badOk.push(`${rel}:${i + 1}`);
    });
    const ok = (n) => OK_LINE.test(lines[n - 1] ?? '');
    const kept = list.filter((f) => !ok(f.line) && !ok(f.endLine));
    if (kept.length) result[rel] = kept;
  };
  for (const dir of TS_DIRS) {
    for (const rel of walk(dir, ['.ts', '.tsx'])) {
      const copy = isCopyFile(rel);
      if (isSkippedTs(rel) || (!copy && !TEXT_DIRS.includes(dir))) continue;
      if (rel.startsWith('utils/i18n/') || rel === 'constants/format.ts') continue;
      const source = fs.readFileSync(path.join(root, rel), 'utf8');
      apply(rel, source, scanTs(source, rel, copy));
    }
  }
  for (const rel of walk(KT_ROOT, ['.kt'])) {
    const source = fs.readFileSync(path.join(root, rel), 'utf8');
    apply(rel, source, scanKt(source));
  }
  return { result, badOk };
}

function readBaseline() {
  try {
    return JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function areaOf(rel) {
  return rel.startsWith('modules/') ? 'kotlin' : rel.split('/')[0];
}

function writeBaseline() {
  const { result } = scanRepo();
  const old = readBaseline();
  const next = {};
  const raised = [];
  for (const [file, list] of Object.entries(result)) {
    next[file] = list.length;
    if (old && list.length > (old[file] ?? 0)) raised.push(`${file}: ${old[file] ?? 0} -> ${list.length}`);
  }
  if (raised.length) {
    console.error('Refusing to write the baseline: it would raise a count. Move the new text to a copy file or strings.xml.\n  ' + raised.join('\n  '));
    process.exit(1);
  }
  const sorted = Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : 1)));
  if (!Object.keys(sorted).length) {
    if (fs.existsSync(BASELINE_FILE)) fs.unlinkSync(BASELINE_FILE);
    console.log('Every count is 0: baseline file deleted.');
    return;
  }
  fs.writeFileSync(BASELINE_FILE, JSON.stringify(sorted, null, 2) + '\n');
  const perArea = {};
  for (const [f, c] of Object.entries(sorted)) perArea[areaOf(f)] = (perArea[areaOf(f)] ?? 0) + c;
  console.log(`Baseline written: ${Object.keys(sorted).length} files, ${Object.values(sorted).reduce((a, b) => a + b, 0)} strings`);
  console.log(Object.entries(perArea).map(([a, c]) => `  ${a}: ${c}`).join('\n'));
}

function hardcodedTextChecks() {
  console.log('\nhardcoded text');
  // The rules themselves, on small samples, so a change to the scanner cannot quietly loosen them.
  const n = (src, f = 'app/x.tsx', copy = false) => scanTs(src, f, copy).length;
  check('rule: <Text>Hello there</Text> is caught', n('const a = <Text>Hello there</Text>;') === 1);
  check('rule: <Text>{n} files</Text> is caught', n('const a = <Text>{n} files</Text>;') === 1);
  check('rule: a title wrapped over two lines counts once', n('const a = <Row\n  title=\n    "Speed limit"\n/>;') === 1);
  check('rule: a template accessibilityLabel is caught', n('const a = <Row accessibilityLabel={`Speed limit, ${x}`} />;') === 1);
  check('rule: { label: "mkv" } and { code: "DISK_FULL" } are not text', n("const a = { label: 'mkv', message: 'DISK_FULL' };") === 0);
  check('rule: { message: "Storage full." } is caught', n("const a = { message: 'Storage full.' };") === 1);
  check('rule: a plural ternary counts once', n("const a = n === 1 ? 'peer' : 'peers';") === 1);
  check('rule: toLocaleString and Intl are caught', n("const a = x.toLocaleString('en-US'); const b = new Intl.NumberFormat('en');") === 2);
  check('rule: a button label passed as submitLabel is caught', n('const a = <InputSheet submitLabel="Add" />;') === 1);
  check('rule: generic props count only on text components', n('const a = <ListRow value="Off" />; const b = <Switch value="Off" />;') === 1);
  check('rule: copy file sentence built with a template is caught', n('export const f = (n: number) => `${n} more sources are off.`;', 'constants/aCopy.ts', true) === 1);
  check('rule: copy file tree needs defineCopy', n("export const fooCopy = { a: 'Hello there' };", 'constants/fooCopy.ts', true) === 1 && n("export const fooCopy = defineCopy('foo', { a: 'Hello there' });", 'constants/fooCopy.ts', true) === 0);
  const kt = (s) => scanKt(s).length;
  check('rule: Kotlin setContentTitle("Hi there") is caught', kt('fun f() { builder.setContentTitle("Hi there") }') === 1);
  check('rule: Kotlin getString and codes are not text', kt('fun f() { builder.setContentTitle(getString(R.string.maglev_x)); Log.d("Maglev", "oops") }') === 0);
  check('rule: Kotlin string template and String.format are caught', kt('fun f() { b.setContentText("Done $n") ; b.setContentText(String.format("%d left", n)) }') === 2);
  check('rule: Kotlin text in a *Text object is caught, when-keys are not', kt('object FooText { const val A = "Adding…"; fun f(c: String) = when (c) { "DISK_FULL" -> x else -> y } }') === 1);
  check('rule: Kotlin comments are not text', kt('// setContentTitle("Hi there")\nfun f() {}') === 0);
  const okLine = '<Text>Hello there</Text> // i18n-ok: sample';
  check('rule: i18n-ok with a reason is accepted, an empty one is flagged', OK_LINE.test(okLine) && !OK_LINE.test('x // i18n-ok:') && OK_EMPTY.test('x // i18n-ok:'));
  const pl = (a, b) => `<resources><plurals name="p"><item quantity="one">${a}</item><item quantity="other">${b}</item></plurals></resources>`;
  check('rule: strings.xml plural items may differ in width or precision but not in argument or type', stringsXmlProblems(pl('%1$.1f MB', '%1$.2f MB')).length === 0 && stringsXmlProblems(pl('%1$02d', '%1$d')).length === 0 && stringsXmlProblems(pl('%1$.1f', '%1$.1s')).length === 1 && stringsXmlProblems(pl('%1$.1f %2$d', '%1$.1f')).length === 1 && stringsXmlProblems(pl('100%% %1$d', '100%% %1$5d')).length === 0);
  check('rule: strings.xml plural items must use the same arguments', stringsXmlProblems('<resources><plurals name="p"><item quantity="one">%1$d file</item><item quantity="other">%1$d files left %2$s</item></plurals></resources>').length === 1 && stringsXmlProblems('<resources><plurals name="p"><item quantity="one">%1$d file</item><item quantity="other">%1$d files</item></plurals></resources>').length === 0);

  const { result, badOk } = scanRepo();
  check('every "i18n-ok:" has a reason', badOk.length === 0, badOk.join(', '));

  // strings.xml: well formed, and every maglev_* used from Kotlin exists.
  const xmlFiles = walk('modules/maglev-engine/android/src/main/res', ['strings.xml']);
  const defined = { string: new Map(), plurals: new Map() };
  // The default strings are read first, so a translation is compared whatever order the folders come in.
  const isDefaultXml = (rel) => /\/values\/strings\.xml$/.test(rel);
  for (const rel of xmlFiles.filter(isDefaultXml)) {
    const names = stringNames(fs.readFileSync(path.join(root, rel), 'utf8'));
    for (const kind of ['string', 'plurals']) for (const [k, v] of names[kind]) defined[kind].set(k, v);
  }
  for (const rel of xmlFiles) {
    const xml = fs.readFileSync(path.join(root, rel), 'utf8');
    const problems = stringsXmlProblems(xml);
    check(`${rel} is well formed`, problems.length === 0, problems.join('; '));
    const names = stringNames(xml);
    // A translation must take the same arguments as the default string.
    const isDefault = isDefaultXml(rel);
    for (const kind of ['string', 'plurals']) {
      for (const [k, v] of names[kind]) {
        if (!isDefault && defined[kind].has(k)) check(`${rel}: ${k} takes the same arguments as the default`, defined[kind].get(k) === v);
      }
    }
  }
  const missing = [];
  for (const rel of walk(KT_ROOT, ['.kt'])) {
    const { masked } = ktTokenize(fs.readFileSync(path.join(root, rel), 'utf8'));
    for (const m of masked.matchAll(/\bR\.(string|plurals)\.(maglev_\w+)/g)) if (!defined[m[1]].has(m[2])) missing.push(`${rel}: R.${m[1]}.${m[2]}`);
  }
  check('every R.string.maglev_* and R.plurals.maglev_* used in Kotlin is in strings.xml', missing.length === 0, '\n    ' + missing.join('\n    '));

  // The baseline: a file may hold at most its baseline count; a file not listed must hold none.
  const baseline = readBaseline() ?? {};
  const over = [];
  const canDrop = [];
  for (const [file, list] of Object.entries(result)) {
    const allowed = baseline[file] ?? 0;
    if (list.length > allowed) over.push(`${file}: ${list.length} found, baseline ${allowed} (new hardcoded text)\n` + list.map((f) => `      ${file}:${f.line}  ${f.text}`).join('\n'));
  }
  for (const [file, allowed] of Object.entries(baseline)) {
    const now = result[file]?.length ?? 0;
    if (now < allowed) canDrop.push(`${file} can drop to ${now}`);
  }
  check('no new hardcoded text (counts per file are within scripts/i18n-baseline.json)', over.length === 0, '\n    ' + over.join('\n    '));
  if (canDrop.length) console.log(`  note baseline for ${canDrop.length} file(s) can drop: run "node scripts/test-copy-voice.js --write-baseline"\n    ${canDrop.slice(0, 10).join('\n    ')}`);
  const perArea = {};
  for (const [f, l] of Object.entries(result)) perArea[areaOf(f)] = (perArea[areaOf(f)] ?? 0) + l.length;
  console.log(`  hardcoded text now: ${Object.entries(perArea).map(([a, c]) => `${a} ${c}`).join(', ') || 'none'}`);
}

async function main() {
  if (process.argv.includes('--write-baseline')) {
    writeBaseline();
    return;
  }
  const copy = await import('../constants/copy.ts');
  const { notices, banners, empty, glossary, ACRONYMS, PROPER_WORDS } = copy;

  const items = [];
  collect(notices, ['notices'], 'notice', items);
  collect(banners, ['banners'], 'banner', items);
  collect(empty, ['empty'], 'empty', items);
  // Font setting descriptions follow the banner body rules (16 words, ends with a period).
  for (const o of copy.fontStyleCopy.options) collect(o.description, ['fontStyleCopy', o.value], 'banner.body', items);
  // In-app updates: notices and hints follow the notice and banner body rules.
  collect(copy.updateCopy.notices, ['updateCopy', 'notices'], 'notice', items);
  collect(copy.updateCopy.hints, ['updateCopy', 'hints'], 'banner.body', items);
  for (const m of copy.updateCopy.modes) collect(m.description, ['updateCopy', 'modes', m.value], 'banner.body', items);
  // Self-updating lists: sentences follow the banner body rules, row values the universal rules.
  collect(copy.listsCopy.hints, ['listsCopy', 'hints'], 'banner.body', items);
  collect(copy.listsCopy.values, ['listsCopy', 'values'], 'value', items);
  collect(copy.listsCopy.providers, ['listsCopy', 'providers'], 'value', items);
  collect(copy.listsCopy.browser, ['listsCopy', 'browser'], 'notice', items);
  check('copy.ts exports strings to lint', items.length > 60, String(items.length));

  const problems = [];
  for (const it of items) {
    const prob = universalProblems(it.text, ACRONYMS, PROPER_WORDS, glossary);
    const n = words(it.text).length;
    const endsPeriod = /\.$/.test(it.text);
    switch (it.kind) {
      case 'notice':
        if (n > 12) prob.push(`${n} words, max 12`);
        if (!endsPeriod) prob.push('does not end with a period');
        break;
      case 'banner.title':
      case 'empty.title':
        if (n > (it.kind === 'banner.title' ? 8 : 5)) prob.push(`${n} words, max ${it.kind === 'banner.title' ? 8 : 5}`);
        if (endsPeriod) prob.push('title ends with a period');
        break;
      case 'banner.body':
      case 'empty.body':
        if (n > 16) prob.push(`${n} words, max 16`);
        if (!endsPeriod) prob.push('does not end with a period');
        break;
      default:
        // A bare string inside empty (a body variant) follows the body rules.
        if (it.kind === 'empty') {
          if (n > 16) prob.push(`${n} words, max 16`);
          if (!endsPeriod) prob.push('does not end with a period');
        }
    }
    for (const x of prob) problems.push(`${it.path}: ${x} -> "${it.text}"`);
  }
  check('every copy.ts string follows the voice rules', problems.length === 0, '\n    ' + problems.join('\n    '));

  const emptyBlocks = items.filter((i) => i.kind === 'empty.title');
  const noBody = [];
  for (const group of Object.values(empty)) {
    for (const [k, v] of Object.entries(group)) {
      const r = typeof v === 'function' ? v('3') : v;
      if (r && typeof r === 'object' && r.title && !r.body) noBody.push(k);
    }
  }
  check('empty titles exist', emptyBlocks.length > 10);
  // Empty states without a body here get one from the engine at run time (an error message).
  check('only run-time-body empty states omit a body', noBody.every((k) => ['timedOut', 'readFailed', 'waitingForNetwork', 'deviceOnNetwork', 'badLink', 'loadFailed'].includes(k)), noBody.join(', '));

  // ---- call sites ----
  const SKIP = new Set(['node_modules', '.git']);
  function walk(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out);
      else if (/\.tsx?$/.test(e.name)) out.push(p);
    }
    return out;
  }
  const files = [...walk(path.join(root, 'app')), ...walk(path.join(root, 'components')), ...walk(path.join(root, 'context'))];
  const rel = (p) => path.relative(root, p).split(path.sep).join('/');

  /** Source of the balanced (...) or <.../> starting at `from`. */
  function balanced(src, from, open, close) {
    let depth = 0;
    for (let i = from; i < src.length; i++) {
      if (src[i] === open) depth++;
      else if (src[i] === close && --depth === 0) return src.slice(from, i + 1);
    }
    return src.slice(from);
  }
  const hasLiteral = (s) => /(['"`])(?:(?!\1)[^\\]|\\.)*[A-Za-z](?:(?!\1)[^\\]|\\.)*\1/.test(s);

  const noticeLiterals = [];
  const emptyLiterals = [];
  const bannerLiterals = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    // showNotice( ... ) calls, not the declaration or the type.
    for (const m of src.matchAll(/\bshowNotice\(/g)) {
      const before = src.slice(Math.max(0, m.index - 16), m.index);
      if (/(?:const|function)\s+$/.test(before)) continue;
      const call = balanced(src, m.index + 'showNotice'.length, '(', ')');
      // Only the text/message values count: strip the tone and other short keys first.
      const body = call.replace(/\b(?:tone|actionLabel)\s*:\s*'[^']*'/g, '');
      if (/\b(?:message|text)\s*:\s*(?:['"`]|[^,}]*\?\s*['"`])/.test(body) || /\?\s*\{[^}]*(?:message|text)\s*:\s*['"`]/.test(body)) {
        noticeLiterals.push(`${rel(f)}: ${call.replace(/\s+/g, ' ').slice(0, 90)}`);
      }
    }
    for (const m of src.matchAll(/<EmptyBlock\b/g)) {
      const tag = balanced(src, m.index, '<', '>');
      // Walk to the end of the opening tag, treating {...} as nested.
      let depth = 0, end = m.index;
      for (let i = m.index; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') depth--;
        else if (depth === 0 && src[i] === '>' ) { end = i; break; }
      }
      const open = src.slice(m.index, end + 1);
      void tag;
      if (/\b(?:title|body)=["']/.test(open) || /\b(?:title|body)=\{\s*[`'"]/.test(open)) emptyLiterals.push(`${rel(f)}: ${open.replace(/\s+/g, ' ').slice(0, 90)}`);
    }
    for (const m of src.matchAll(/<Banner\b/g)) {
      let depth = 0, end = m.index;
      for (let i = m.index; i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') depth--;
        else if (depth === 0 && src[i] === '>') { end = i; break; }
      }
      const open = src.slice(m.index, end + 1);
      if (/\b(?:title|body)=["']/.test(open) || /\b(?:title|body)=\{\s*[`'"]/.test(open)) bannerLiterals.push(`${rel(f)}: ${open.replace(/\s+/g, ' ').slice(0, 90)}`);
    }
  }
  check('showNotice never gets an inline string', noticeLiterals.length === 0, '\n    ' + noticeLiterals.join('\n    '));
  check('EmptyBlock title and body never inline strings', emptyLiterals.length === 0, '\n    ' + emptyLiterals.join('\n    '));
  check('Banner title and body never inline strings', bannerLiterals.length === 0, '\n    ' + bannerLiterals.join('\n    '));

  const teaching = fs.readFileSync(path.join(root, 'components/transfers/TeachingEmptyState.tsx'), 'utf8');
  check('TeachingEmptyState reads its words from copy.ts', /constants\/copy/.test(teaching) && !/>\s*\n\s*Paste a magnet/.test(teaching));

  // ---- copy only from codes (video sites and sign-in) ----
  // Rule T: the engine's own text is named `debugMessage`, so the type checker finds every reader. Only the files below may
  // read it, each for a Rust or engine message in plain English (a link probe, a torrent action), never for a video-site or
  // sign-in result: those screens build their words from the code (`videoSiteErrorMessage`, `signInBlock`).
  const DEBUG_MESSAGE_ALLOWED = {
    'utils/crashLog.ts': 'the debug log, which writes it after DebugLogRedactor',
    'context/EngineContext.tsx': 'the INTERNAL wrap writes it, engineError carries it for Rust-coded failures',
    'utils/assistant/toolRunner.ts': 'an empty placeholder for the assistant when the engine call itself threw',
    'app/(tabs)/index.tsx': 'Rust message of a torrent action',
    'app/add-torrent.tsx': 'Rust message of adding a torrent',
    'app/torrent/[id].tsx': 'Rust message of a torrent action',
    'app/download/[id].tsx': 'engine message of a link download action',
    'app/add-download.tsx': 'link probe and add errors (Rust, plain English); the video-site read reads its code copy',
    'components/transfers/useDownloadActions.ts': 'Rust message of a transfer action',
    'utils/videoSiteStream.ts': 'writes a fixed debug line when no stream variant matches a row; the screen shows STREAM_UNSUPPORTED copy',
    'utils/addErrorNotice.ts': 'the stopped-engine notice reads the reason a failed restart gives (Rust, plain English)',
    'components/transfers/resumeRules.ts': 'the file-health hold shows the engine\'s own sentence',
    'components/browser/foundBatch.ts': 'carries the add error of a batch item',
    'components/browser/StreamSheet.tsx': 'stream probe and add errors (Rust)',
    'components/browser/startFound.ts': 'carries the probe or add error to its caller',
    'components/browser/FoundDownload.tsx': 'link probe and add errors (Rust)',
    'components/detail/DoneActions.tsx': 'Rust message of a file action',
    'components/detail/sheets.tsx': 'Rust message of a file action',
    'components/detail/playActions.ts': 'Rust message of a play action',
    'components/detail/useTorrentDetail.ts': 'Rust message of a detail action',
  };
  const tsFiles = [...walk(path.join(root, 'app')), ...walk(path.join(root, 'components')), ...walk(path.join(root, 'context')), ...walk(path.join(root, 'utils'))];
  const debugReaders = tsFiles.map(rel).filter((f) => /\bdebugMessage\b/.test(fs.readFileSync(path.join(root, f), 'utf8')));
  check('rule T: only allow-listed files touch debugMessage', debugReaders.every((f) => f in DEBUG_MESSAGE_ALLOWED), debugReaders.filter((f) => !(f in DEBUG_MESSAGE_ALLOWED)).join(', '));
  check('rule T: the video-site and sign-in screens that were rewritten never read it', ['app/choose-videos.tsx', 'components/transfers/VideoWorkBanners.tsx', 'utils/videoSites.ts', 'utils/signIn.ts', 'utils/videoPlaylist.ts'].every((f) => !debugReaders.includes(f)));
  check('rule T: EngineResult names the engine text debugMessage, not message', /debugMessage: string;/.test(fs.readFileSync(path.join(root, 'modules/maglev-engine/src/MaglevEngine.types.ts'), 'utf8').split('export type EngineResult')[1].split('export type NativeEncryption')[0]));
  const bridgeSrc = fs.readFileSync(path.join(root, 'modules/maglev-engine/src/MaglevNativeBridge.ts'), 'utf8');
  check('rule T: the bridge moves Kotlin\'s message to debugMessage in one place', /function withDebugMessage/.test(bridgeSrc) && /withDebugMessage\(camelizeKeys/.test(bridgeSrc));

  // Rule C: copy holds no code, no yt-dlp text and no extractor tag.
  const CODE_RE = /\b[A-Z]+_[A-Z_]+\b/;
  const LEAK_RE = /ERROR:|\[[a-z]+(:[a-z]+)?\]/;
  const exported = [];
  for (const [name, value] of Object.entries(copy)) {
    if (value && (typeof value === 'object' || typeof value === 'function' || typeof value === 'string')) collect(value, [name], 'any', exported);
  }
  const vs = await import('../utils/videoSites.ts');
  for (const [code, text] of Object.entries(vs.VIDEO_SITE_MESSAGES)) exported.push({ path: `VIDEO_SITE_MESSAGES.${code}`, kind: 'any', text });
  const quickText = fs.readFileSync(path.join(root, 'modules/maglev-engine/android/src/main/java/com/maglev/engine/share/QuickShareText.kt'), 'utf8');
  const errFns = quickText.slice(quickText.indexOf('fun errorTitle'), quickText.indexOf('enum class ErrorStep'));
  // Only the text right of `->` (the `when` keys are codes on purpose).
  for (const m of errFns.matchAll(/->\s*(?:if\s*\([^)]*\)\s*)?"((?:[^"\\]|\\.)*)"/g)) exported.push({ path: 'QuickShareText.error*', kind: 'any', text: m[1] });
  check('rule C: copy was collected (copy.ts, VIDEO_SITE_MESSAGES, QuickShareText)', exported.length > 400, String(exported.length));
  const leaks = exported.filter((e) => CODE_RE.test(e.text) || LEAK_RE.test(e.text));
  check('rule C: no copy string holds an error code, "ERROR:" or an extractor tag', leaks.length === 0, '\n    ' + leaks.map((l) => `${l.path}: ${l.text}`).join('\n    '));

  // Rule K: Kotlin never logs or notifies from a `.message`.
  function ktFiles(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) ktFiles(p, out);
      else if (e.name.endsWith('.kt')) out.push(p);
    }
    return out;
  }
  const KT = path.join(root, 'modules/maglev-engine/android/src/main/java/com/maglev/engine');
  const ktBad = [];
  for (const f of [...ktFiles(path.join(KT, 'videosites')), ...ktFiles(path.join(KT, 'share'))]) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bLog\.[a-z]\(|\bsetContentTitle\(|\bsetContentText\(/g)) {
      const call = balanced(src, m.index + m[0].length - 1, '(', ')');
      if (/\.message\b/.test(call)) ktBad.push(`${path.relative(KT, f)}: ${call.replace(/\s+/g, ' ').slice(0, 100)}`);
    }
  }
  check('rule K: no Log call or notification text takes a .message', ktBad.length === 0, '\n    ' + ktBad.join('\n    '));

  hardcodedTextChecks();

  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll copy voice checks passed.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
