// Read-only audit: every place the test suite waits on the clock (1.8.3 list,
// kept for 1.8.4). Run it by hand; `npm run lint` is what keeps new clock
// waits out of the node tests (eslint.config.js, "Tests wait for events").
// usage: node tools/clock-audit.mjs <repo> <out.md> <out.csv>   (SHA=<commit> to name it)
// Reads tests/**/*.ts and the fakes under tools/; writes only the two output files.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const [, , repo, outMd, outCsv] = process.argv
const walk = (d) =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n)
    if (n === 'node_modules' || n.startsWith('.')) return []
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|mts|cts|mjs|js)$/.test(n) ? [p] : []
  })
const testFiles = walk(join(repo, 'tests'))
const toolFiles = walk(join(repo, 'tools')).filter((f) => /fake/i.test(f))

// ─── A small tokenizer: positions that are code (not in strings, comments or regexes) ───
function codeMask(src) {
  const code = new Uint8Array(src.length)
  let i = 0
  let prevSig = '' // last significant code char, to tell a regex from a division
  const stack = [] // template literal nesting: '`' or '{'
  while (i < src.length) {
    const c = src[i]
    const n = src[i + 1]
    const inTpl = stack.length && stack[stack.length - 1] === '`'
    if (inTpl) {
      if (c === '\\') {
        i += 2
        continue
      }
      if (c === '`') {
        stack.pop()
        code[i] = 1
        i++
        prevSig = '`'
        continue
      }
      if (c === '$' && n === '{') {
        stack.push('{')
        code[i] = code[i + 1] = 1
        i += 2
        prevSig = '{'
        continue
      }
      i++
      continue
    }
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++
      continue
    }
    if (c === '/' && n === '*') {
      const e = src.indexOf('*/', i + 2)
      i = e < 0 ? src.length : e + 2
      continue
    }
    if (c === "'" || c === '"') {
      const q = c
      i++
      while (i < src.length && src[i] !== q) {
        if (src[i] === '\\') i++
        if (src[i] === '\n') break
        i++
      }
      i++
      prevSig = 'a'
      continue
    }
    if (c === '`') {
      stack.push('`')
      code[i] = 1
      i++
      continue
    }
    if (
      c === '/' &&
      (prevSig === '' ||
        '(,=:[!&|?{};+-*%<>~^'.includes(prevSig) ||
        /\b(return|typeof|case)$/.test(src.slice(Math.max(0, i - 8), i).trimEnd()))
    ) {
      // a regex literal
      i++
      let cls = false
      while (i < src.length && src[i] !== '\n') {
        if (src[i] === '\\') {
          i += 2
          continue
        }
        if (src[i] === '[') cls = true
        else if (src[i] === ']') cls = false
        else if (src[i] === '/' && !cls) break
        i++
      }
      i++
      while (/[a-z]/i.test(src[i] ?? '')) i++
      prevSig = 'a'
      continue
    }
    if (c === '{' && stack.length) stack.push('{')
    if (c === '}' && stack.length && stack[stack.length - 1] === '{') {
      stack.pop()
      if (stack.length && stack[stack.length - 1] === '`') {
        code[i] = 1
        i++
        prevSig = '}'
        continue
      }
    }
    code[i] = 1
    if (!/\s/.test(c)) prevSig = c
    i++
  }
  return code
}

/** From the index of an opening paren: the call's argument texts (top level) and the end index. */
function callArgs(src, code, open) {
  let depth = 0
  const args = []
  let start = open + 1
  for (let i = open; i < src.length; i++) {
    if (!code[i]) continue
    const c = src[i]
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) {
      depth--
      if (depth === 0) {
        args.push(src.slice(start, i))
        return { args, end: i }
      }
    } else if (c === ',' && depth === 1) {
      args.push(src.slice(start, i))
      start = i + 1
    }
  }
  return { args, end: src.length }
}
const lineOf = (src, i) => src.slice(0, i).split('\n').length
const squash = (s, n = 170) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}
/** The matcher after an expect.poll(...): ".toBe(2)" and the like. */
function matcherAfter(src, end) {
  const m = src.slice(end + 1, end + 220).match(/^\s*\.(not\.)?(to\w+)\(([^\n]*)/)
  if (!m) return ''
  const arg = m[3]
  let d = 1
  let k = 0
  for (; k < arg.length && d > 0; k++) {
    if (arg[k] === '(') d++
    else if (arg[k] === ')') d--
  }
  return `.${m[1] ?? ''}${m[2]}(${squash(arg.slice(0, Math.max(0, k - 1)), 60)})`
}

/** What a wait is really for, from the expression it polls. */
function whatFor(expr) {
  const e = expr
  const rules = [
    [
      /stub\.calls|calls\(page|calls\(\s*page|\bcalls\(/,
      'a call the in-memory stub logs (the app asked the main process for something)'
    ],
    [
      /fake\w*\.(bodies|requests|calls|responses|jobs|chats|posts)|\.bodies\b|videoPosts|responseBodies|requests\(/,
      'a request the fake provider server received'
    ],
    [
      /\bjobs\.|videoJob|journal|jobs\(\)|\.jobs\b/,
      'the job journal reaching a state (open, settled, closed)'
    ],
    [/spend\.|ledger|reserved|todayVideo|budgets\(\)/, 'the spending ledger (a hold, a charge)'],
    [
      /messages\(|\.status\b|reply\(|replies\(|idle\(|activities\(\)|\.busy\b/,
      'a chat message / reply reaching a status (the chat service)'
    ],
    [
      /existsSync|readdir|readFile|stat\(|access\(|lstat|\.files\(/,
      'a file on disk (written, moved, removed)'
    ],
    [
      /db\.|assets\.get|\.assets\b|gallery|sessions\.|listSessions|trash/i,
      'a stored record (assets, sessions, Trash)'
    ],
    [
      /\.count\(\)|locator\(|getByRole|getByText|\.isVisible|\.isHidden|isDisabled|isEnabled|isChecked|textContent|innerText|inputValue|getAttribute|evaluate\(|boundingBox|scrollTop|scrollY|activeElement|classList/,
      'the page showing something (DOM: an element, its text, state or position)'
    ],
    [/push|notif/i, 'a push / notification sent'],
    [/phone|device|pair/i, 'the phone service (pairing, devices)'],
    [/ffmpeg|convert|render/i, 'a conversion / ffmpeg job'],
    [/server|listen|port|http/i, 'a local server or connection'],
    [/models|catalog|refresh/i, 'the models list / refresh']
  ]
  for (const [re, label] of rules) if (re.test(e)) return label
  return 'see the expression'
}

const rows = []
const isBrowser = (f) => /\.browser\.test\.ts$/.test(f)
for (const f of testFiles) {
  const src = readFileSync(f, 'utf8')
  const code = codeMask(src)
  const rel = relative(repo, f).replace(/\\/g, '/')
  const browser = isBrowser(f)
  // vi.waitFor(...)
  for (const m of src.matchAll(/\bvi\s*\.\s*waitFor\s*\(/g)) {
    if (!code[m.index]) continue
    const open = m.index + m[0].length - 1
    const { args } = callArgs(src, code, open)
    const opt = args[1] ?? ''
    // `{ timeout: 10_000 }`, or the short form `{ timeout }` (a variable).
    const t = opt.match(/timeout\s*:\s*([\w_.]+)/) ?? opt.match(/\b(timeout)\b/)
    rows.push({
      file: rel,
      line: lineOf(src, m.index),
      kind: 'vi.waitFor',
      project: browser ? 'browser' : 'node',
      limit: t ? `explicit ${t[1]}` : 'default 1 s',
      fixed: !t,
      expr: squash(args[0] ?? ''),
      expect: '',
      what: whatFor(args[0] ?? '')
    })
  }
  // expect.poll(...) (also "expect\n  .poll(")
  for (const m of src.matchAll(/\bexpect\s*\.\s*poll\s*\(/g)) {
    if (!code[m.index]) continue
    const open = m.index + m[0].length - 1
    const { args, end } = callArgs(src, code, open)
    const opt = args[1] ?? ''
    // `{ timeout: 10_000 }`, or the short form `{ timeout }` (a variable).
    const t = opt.match(/timeout\s*:\s*([\w_.]+)/) ?? opt.match(/\b(timeout)\b/)
    rows.push({
      file: rel,
      line: lineOf(src, m.index),
      kind: 'expect.poll',
      project: browser ? 'browser' : 'node',
      limit: t ? `explicit ${t[1]}` : browser ? 'default 10 s (config)' : 'default 1 s',
      fixed: !t,
      expr: squash(args[0] ?? ''),
      expect: matcherAfter(src, end),
      what: whatFor(args[0] ?? '')
    })
  }
  // Fixed sleeps and timers in the tests (and their helpers): setTimeout, waitForTimeout, sleep/delay helpers.
  const lines = src.split('\n')
  for (const m of src.matchAll(
    /\bsetTimeout\s*\(|\bwaitForTimeout\s*\(|\b(sleep|delay|pause)\s*\(\s*\d/g
  )) {
    if (!code[m.index]) continue
    const ln = lineOf(src, m.index)
    const text = lines[ln - 1]
    const open = src.indexOf('(', m.index)
    const { args } = callArgs(src, code, open)
    const ms = m[0].startsWith('setTimeout') ? (args[1] ?? '').trim() : (args[0] ?? '').trim()
    // The comment or code just above, for what it's there for.
    let ctx = ''
    for (let k = ln - 2; k >= Math.max(0, ln - 4); k--) {
      const l = lines[k].trim()
      if (l.startsWith('//')) {
        ctx = l.replace(/^\/\/\s*/, '')
        break
      }
    }
    const after = []
    for (let k = ln; k < lines.length && after.length < 2; k++) {
      const l = lines[k].trim()
      if (!l || l.startsWith('//') || l === '}' || l === '})') continue
      after.push(l)
    }
    const kind = m[0].startsWith('waitForTimeout')
      ? 'page.waitForTimeout'
      : m[0].startsWith('setTimeout')
        ? /new Promise|await/.test(text)
          ? 'sleep (setTimeout)'
          : 'timer (setTimeout)'
        : 'sleep helper'
    rows.push({
      file: rel,
      line: ln,
      kind,
      project: browser ? 'browser' : 'node',
      limit: `${ms || '?'} ms`,
      fixed: true,
      expr: squash(text),
      expect: '',
      what: `${ctx ? `comment: ${squash(ctx, 120)}; ` : ''}then: ${squash(after.join(' ⏎ '), 150)}`,
      helper: !/\.test\.ts$/.test(f)
    })
  }
  // Fake clocks (deterministic; listed for completeness).
  for (const m of src.matchAll(
    /\bvi\s*\.\s*(useFakeTimers|advanceTimersByTime(Async)?|runAllTimers(Async)?|runOnlyPendingTimers(Async)?|setSystemTime)\s*\(/g
  )) {
    if (!code[m.index]) continue
    rows.push({
      file: rel,
      line: lineOf(src, m.index),
      kind: `fake clock: ${m[1]}`,
      project: browser ? 'browser' : 'node',
      limit: '-',
      fixed: false,
      expr: squash(src.split('\n')[lineOf(src, m.index) - 1]),
      expect: '',
      what: 'a fake clock the test moves itself (no real waiting)'
    })
  }
}
// Fixed delays inside the fakes the tests talk to (tools/**/fake*).
for (const f of toolFiles) {
  const src = readFileSync(f, 'utf8')
  const code = codeMask(src)
  const rel = relative(repo, f).replace(/\\/g, '/')
  const lines = src.split('\n')
  for (const m of src.matchAll(/\bsetTimeout\s*\(|\bsetInterval\s*\(/g)) {
    if (!code[m.index]) continue
    const ln = lineOf(src, m.index)
    const open = src.indexOf('(', m.index)
    const { args } = callArgs(src, code, open)
    let ctx = ''
    for (let k = ln - 2; k >= Math.max(0, ln - 4); k--) {
      const l = lines[k].trim()
      if (l.startsWith('//')) {
        ctx = l.replace(/^\/\/\s*/, '')
        break
      }
    }
    rows.push({
      file: rel,
      line: ln,
      kind: 'fake server timer',
      project: 'fake',
      limit: `${(args[1] ?? '').trim() || '?'} ms`,
      fixed: true,
      expr: squash(lines[ln - 1]),
      expect: '',
      what: ctx ? `comment: ${squash(ctx, 140)}` : 'see the line'
    })
  }
}

// ─── Output ───
const order = [
  ['vi.waitFor', 'node', 'default 1 s'],
  ['expect.poll', 'node', 'default 1 s'],
  ['vi.waitFor', 'browser', 'default 1 s'],
  ['sleep (setTimeout)', 'bodies', null],
  ['sleep (setTimeout)', 'helpers', null],
  ['page.waitForTimeout', null, null],
  ['sleep helper', null, null],
  ['timer (setTimeout)', 'bodies', null],
  ['timer (setTimeout)', 'helpers', null],
  ['expect.poll', 'browser', 'default 10 s (config)'],
  ['fake server timer', null, null]
]
const sel = (kind, project, limit) =>
  rows.filter(
    (r) =>
      r.kind === kind &&
      (!project ||
        (project === 'helpers'
          ? r.helper
          : project === 'bodies'
            ? r.helper === false
            : r.project === project)) &&
      (!limit || r.limit === limit)
  )
const titles = {
  'vi.waitFor|node|default 1 s': 'Node tests: vi.waitFor with the default 1 s',
  'expect.poll|node|default 1 s': 'Node tests: expect.poll with the default 1 s',
  'vi.waitFor|browser|default 1 s': 'Browser tests: vi.waitFor with the default 1 s',
  'sleep (setTimeout)|bodies|': 'Fixed sleeps in test bodies (await a setTimeout)',
  'sleep (setTimeout)|helpers|':
    'Fixed delays in test helpers, harnesses and stubs (await a setTimeout)',
  'page.waitForTimeout||': 'Fixed sleeps in browser tests (page.waitForTimeout)',
  'sleep helper||': 'Sleep helpers',
  'timer (setTimeout)|bodies|': 'Fixed timers in test bodies (setTimeout that schedules something)',
  'timer (setTimeout)|helpers|': 'Fixed timers in test helpers, harnesses and stubs',
  'expect.poll|browser|default 10 s (config)':
    'Browser tests: expect.poll with the default (10 s, from vitest.config.ts)',
  'fake server timer||': 'Fixed timers inside the fakes the tests talk to (tools/)'
}
let md = `# Clock-based waits in the test suite\n\nRead-only audit of the tests at ${process.env.SHA ?? '?'} (no code changed). For the separate test-stability PR.\n\n`
md += `Defaults: \`vi.waitFor\` gives up after **1 s** unless a \`timeout\` is passed (both projects). \`expect.poll\` gives up after **1 s** in the node project and **10 s** in the browser project (\`vitest.config.ts\`: \`expect: { poll: { timeout: 10_000 } }\`).\n\n`
md += `"Waits for" is read from the polled expression (a pattern label, then the expression itself); the expected value is the matcher after an \`expect.poll\`.\n\n## Counts\n\n| What | Where | Limit | Count | Files |\n|---|---|---|---|---|\n`
for (const [k, p, l] of order) {
  const r = sel(k, p, l)
  md += `| ${k} | ${p === 'bodies' ? 'test bodies' : p === 'helpers' ? 'helpers/stubs' : (p ?? (k === 'fake server timer' ? 'tools/' : 'tests'))} | ${l ?? 'fixed'} | ${r.length} | ${new Set(r.map((x) => x.file)).size} |\n`
}
const explicitW = rows.filter((r) => r.kind === 'vi.waitFor' && r.limit.startsWith('explicit'))
const explicitP = rows.filter((r) => r.kind === 'expect.poll' && r.limit.startsWith('explicit'))
const fakeClocks = rows.filter((r) => r.kind.startsWith('fake clock'))
md += `| vi.waitFor | both | explicit timeout | ${explicitW.length} | ${new Set(explicitW.map((x) => x.file)).size} |\n`
md += `| expect.poll | both | explicit timeout | ${explicitP.length} | ${new Set(explicitP.map((x) => x.file)).size} |\n`
md += `| fake clock (vi.useFakeTimers etc.) | both | none: the test moves it | ${fakeClocks.length} | ${new Set(fakeClocks.map((x) => x.file)).size} |\n\n`
for (const [k, p, l] of order) {
  const r = sel(k, p, l)
  if (!r.length) continue
  md += `## ${titles[`${k}|${p ?? ''}|${l ?? ''}`]} (${r.length})\n\n`
  let file = ''
  for (const x of r.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)) {
    if (x.file !== file) {
      file = x.file
      md += `\n**${file}**\n\n`
    }
    md += `- \`${x.file}:${x.line}\`${x.kind.startsWith('sleep') || x.kind.includes('Timeout') || x.kind.includes('timer') ? ` (${x.limit})` : ''}: ${x.what}${x.expect ? `, expected \`${x.expect.replace(/`/g, "'")}\`` : ''}. \`${x.expr.replace(/`/g, "'")}\`\n`
  }
  md += '\n'
}
md += `## With an explicit timeout (still the clock, but deliberate): by file\n\n`
const byFile = (list) =>
  [...list.reduce((m, r) => m.set(r.file, [...(m.get(r.file) ?? []), r.line]), new Map())].sort(
    (a, b) => a[0].localeCompare(b[0])
  )
for (const [f, ls] of byFile([...explicitW, ...explicitP]))
  md += `- \`${f}\`: lines ${ls.sort((a, b) => a - b).join(', ')}\n`
md += `\n## Fake clocks (deterministic; no change needed): by file\n\n`
for (const [f, ls] of byFile(fakeClocks))
  md += `- \`${f}\`: lines ${ls.sort((a, b) => a - b).join(', ')}\n`
writeFileSync(outMd, md)
const csv = ['file,line,kind,project,limit,waits_for,expected,expression']
  .concat(
    rows.map((r) =>
      [r.file, r.line, r.kind, r.project, r.limit, r.what, r.expect, r.expr]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(',')
    )
  )
  .join('\n')
writeFileSync(outCsv, csv)
console.log(
  JSON.stringify(
    Object.fromEntries(
      order.map(([k, p, l]) => [`${k} ${p ?? ''} ${l ?? ''}`.trim(), sel(k, p, l).length])
    ),
    null,
    1
  )
)
console.log(
  'explicit waitFor',
  explicitW.length,
  'explicit poll',
  explicitP.length,
  'fake clocks',
  fakeClocks.length,
  'rows',
  rows.length
)
