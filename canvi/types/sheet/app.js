// Sheet: collaborative data stays one document per row. Formatting lives beside
// the values on that row, so agents can still address every cell with canvi doc.
// CANVI_STATIC turns the same renderer into a read-only static-site export.
(async () => {
  const $ = (tag, props = {}, ...kids) => {
    const el = Object.assign(document.createElement(tag), props)
    el.append(...kids.flat().filter(k => k != null && k !== false))
    return el
  }
  const snapshot = window.CANVI_STATIC
  const table = document.getElementById('sheet')
  let db, meta, can = false
  if (!snapshot) {
    ;[db] = await Promise.all(['db'].map(n => claude.use(n)))
    if (!db) return void document.body.append('Open this sheet in Canvi.')
    meta = db.doc('meta/sheet')
    const user = await claude.use('user')
    can = ['interact', 'edit', 'owner'].includes((await user.me()).role)
  }
  let cols = [], rows = [], cells = [], sort = null, stale = false, selection = null
  const key = c => String.fromCharCode(97 + c)
  // from is the active cell at the start of a selection; to is its far edge.
  const here = () => selection?.from || selection?.to
  const each = fn => {
    if (!selection) return
    const { c1, c2, r1, r2 } = selection
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) fn(c, r)
  }
  const locate = (c, r, to = false) => {
    const from = to && selection ? selection.from : { c, r }
    selection = { from, to: to ? { c, r } : { c, r } }
    selection.c1 = Math.min(from.c, c); selection.c2 = Math.max(from.c, c)
    selection.r1 = Math.min(from.r, r); selection.r2 = Math.max(from.r, r)
  }
  const raw = (c, r) => rows[r]?.[key(c)] ?? ''
  const format = (c, r) => rows[r]?._fmt?.[key(c)] || {}
  const name = (c, r) => key(c).toUpperCase() + (r + 1)

  // Values: numbers and text as typed. Formulas understand A1 references,
  // absolute $A$1 references, ranges, arithmetic and the common functions below.
  function value(c, r, depth = 0) {
    const v = raw(c, r)
    if (typeof v !== 'string' || v[0] !== '=') return v
    if (depth > 40) return '#LOOP'
    try { return calc(v.slice(1).toUpperCase().replace(/\s+/g, ''), depth + 1) } catch (e) { return typeof e === 'string' ? e : '#ERR' }
  }
  const FN = {
    SUM: v => v.reduce((a, b) => a + b, 0), AVG: v => FN.SUM(v) / v.length,
    MIN: v => Math.min(...v), MAX: v => Math.max(...v), COUNT: v => v.length,
    COUNTA: v => v.length, PRODUCT: v => v.reduce((a, b) => a * b, 1),
    MEDIAN: v => { const a = [...v].sort((x, y) => x - y); return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2 },
    ROUND: v => { const p = 10 ** (v[1] || 0); return Math.round(v[0] * p) / p },
  }
  function calc(src, depth) {
    const tok = src.match(/\$?[A-Z]\$?\d+:\$?[A-Z]\$?\d+|\$?[A-Z]\$?\d+|[A-Z]+|\d*\.?\d+|[-+*\/(),]/g) || []
    if (tok.join('') !== src) throw 0
    let i = 0
    const at = t => {
      t = t.replaceAll('$', '')
      return value(t.charCodeAt(0) - 65, +t.slice(1) - 1, depth)
    }
    const range = t => {
      let [a, b] = t.split(':').map(x => x.replaceAll('$', ''))
      const out = [], ca = a.charCodeAt(0), cb = b.charCodeAt(0), ra = +a.slice(1), rb = +b.slice(1)
      for (let c = Math.min(ca, cb); c <= Math.max(ca, cb); c++) for (let r = Math.min(ra, rb); r <= Math.max(ra, rb); r++) out.push(value(c - 65, r - 1, depth))
      return out
    }
    const atom = () => {
      const t = tok[i++]
      if (t === '(') { const v = expr(); if (tok[i++] !== ')') throw 0; return v }
      if (t === '-') return -atom()
      if (t === '+') return atom()
      if (FN[t]) {
        const vals = []
        if (tok[i++] !== '(') throw 0
        for (; tok[i] !== ')' && i < tok.length;) tok[i] === ',' ? i++ : tok[i].includes(':') ? vals.push(...range(tok[i++])) : vals.push(expr())
        if (tok[i++] !== ')') throw 0
        const plain = vals.filter(v => v !== '' && (t === 'COUNTA' || !isNaN(+v)))
        if (!plain.length && t !== 'SUM' && t !== 'PRODUCT') throw 0
        return t === 'COUNTA' ? plain.length : FN[t](plain.map(Number))
      }
      const v = /^\$?[A-Z]\$?\d+$/.test(t) ? at(t) : t
      if (v !== '' && isNaN(+v)) throw String(v)[0] === '#' ? v : 0
      return +v
    }
    const term = () => { let v = atom(); while (tok[i] === '*' || tok[i] === '/') v = tok[i++] === '*' ? v * atom() : v / atom(); return v }
    const expr = () => { let v = term(); while (tok[i] === '+' || tok[i] === '-') v = tok[i++] === '+' ? v + term() : v - term(); return v }
    const out = expr()
    if (i < tok.length || !isFinite(out)) throw 0
    return Math.round(out * 1e9) / 1e9
  }

  const color = v => /^#[0-9a-f]{6}$/i.test(v || '') ? v : ''
  function shown(c, r, v) {
    const nf = format(c, r).nf
    if (typeof v !== 'number' || !nf) return v
    if (nf === 'currency') return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(v)
    if (nf === 'percent') return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(v * 100) + '%'
    if (nf === 'number') return new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v)
    return v
  }
  function paint() {
    for (const [td, c, r] of cells) {
      const v = value(c, r), f = format(c, r)
      if (td !== document.activeElement) td.textContent = shown(c, r, v)
      const chosen = selection && c >= selection.c1 && c <= selection.c2 && r >= selection.r1 && r <= selection.r2
      td.className = [typeof v === 'number' ? 'num' : '', String(v)[0] === '#' ? 'err' : '', chosen ? 'selected' : '', selection?.from.c === c && selection.from.r === r ? 'active' : ''].filter(Boolean).join(' ')
      td.style.fontWeight = f.b ? '650' : ''
      td.style.fontStyle = f.i ? 'italic' : ''
      td.style.textDecoration = f.u ? 'underline' : ''
      td.style.textAlign = /^left|center|right$/.test(f.align) ? f.align : ''
      td.style.color = color(f.color)
      td.style.background = color(f.bg)
      td.style.whiteSpace = f.wrap ? 'pre-wrap' : ''
    }
    const at = here()
    if (at && document.getElementById('cellref')) document.getElementById('cellref').textContent = selection.c1 === selection.c2 && selection.r1 === selection.r2 ? name(at.c, at.r) : `${name(selection.c1, selection.r1)}:${name(selection.c2, selection.r2)}`
    document.getElementById('hint').textContent = can ? 'Type in a cell or the formula bar. Shift-click selects a range.' : 'Read only'
  }
  function draw() {
    if (table.contains(document.activeElement) && document.activeElement.tagName === 'TD') return void ((stale = true), paint())
    stale = false
    cells = []
    const order = rows.map((_, r) => r)
    const cmp = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b)))
    if (sort) order.sort((x, y) => cmp(value(sort.c, x), value(sort.c, y)) * sort.dir)
    table.replaceChildren(
      $('thead', {}, $('tr', {}, $('th'), cols.map((label, c) => $('th', { title: `Column ${key(c).toUpperCase()}. Click to sort.`,
        onclick: () => { sort = sort?.c !== c ? { c, dir: 1 } : sort.dir > 0 ? { c, dir: -1 } : null; draw() } },
        label + (sort?.c === c ? (sort.dir > 0 ? ' ↑' : ' ↓') : ''),
        can && $('button', { textContent: '✎', title: 'Rename', onclick: e => { e.stopPropagation(); const next = prompt('Column name', label); if (next) meta.update({ cols: cols.with(c, next) }) } }))),
        can && cols.length < 26 && $('th', { textContent: '+', title: 'Add a column', onclick: () => { locate(cols.length - 1, here()?.r ?? 0); insertColumn() } }))),
      $('tbody', {}, order.map(r => $('tr', {},
        $('th', {}, String(r + 1), can && $('button', { textContent: '×', title: 'Delete this row', onclick: () => { locate(0, r); deleteRow() } })),
        cols.map((_, c) => cell(c, r))))))
    paint()
  }

  function cell(c, r) {
    const td = $('td')
    td.dataset.c = c; td.dataset.r = r
    cells.push([td, c, r])
    if (!can) return td
    td.tabIndex = 0
    td.onmousedown = e => { if (e.shiftKey && selection) { e.preventDefault(); locate(c, r, true); paint() } }
    td.onfocus = () => {
      locate(c, r)
      td.valueBefore = raw(c, r)
      td.dataset.edited = ''
      td.textContent = raw(c, r)
      document.getElementById('fx').value = raw(c, r)
      document.getElementById('numfmt').value = format(c, r).nf || 'plain'
      paint()
      getSelection().selectAllChildren(td)
    }
    td.oninput = () => { td.dataset.edited = '1'; document.getElementById('fx').value = td.textContent }
    td.onblur = () => { write(c, r, td.textContent.trim(), td.valueBefore); setTimeout(() => (stale ? draw() : paint())) }
    td.onkeydown = e => {
      if (e.key === 'Escape') { e.preventDefault(); td.textContent = raw(c, r); td.blur(); return }
      const move = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0], Enter: [1, 0], Tab: [0, e.shiftKey ? -1 : 1] }[e.key]
      if (e.key === 'Delete' && selection) { e.preventDefault(); clear(); return }
      if (!move || (e.key.startsWith('Arrow') && td.dataset.edited)) return
      if (e.shiftKey && e.key.startsWith('Arrow') && selection) {
        e.preventDefault()
        const at = selection.to, dr = Math.max(0, Math.min(rows.length - 1, at.r + move[0])), dc = Math.max(0, Math.min(cols.length - 1, at.c + move[1]))
        locate(dc, dr, true); paint(); return
      }
      e.preventDefault()
      const tr = Math.max(0, Math.min(rows.length - 1, r + move[0])), tc = Math.max(0, Math.min(cols.length - 1, c + move[1]))
      td.blur()
      setTimeout(() => cells.find(([, cc, rr]) => cc === tc && rr === tr)?.[0].focus())
    }
    return td
  }

  async function write(c, r, text, before = raw(c, r)) {
    const next = text !== '' && !isNaN(+text) ? +text : text
    if (next === before || !can) return
    rows[r][key(c)] = next
    await db.doc('rows/' + rows[r].id).update({ [key(c)]: next })
    document.getElementById('fx').value = next
  }
  async function restyle(change) {
    const todo = new Map()
    each((c, r) => {
      if (!todo.has(r)) todo.set(r, { ...(rows[r]._fmt || {}) })
      const all = todo.get(r), f = { ...(all[key(c)] || {}) }
      change(f, format(c, r)); all[key(c)] = f
    })
    for (const [r, all] of todo) { rows[r]._fmt = all; await db.doc('rows/' + rows[r].id).update({ _fmt: all }) }
    paint()
  }
  async function clear() {
    const count = selection || { r1: 0, r2: -1 }
    for (let r = count.r1; r <= count.r2; r++) {
      const patch = {}
      for (let c = count.c1; c <= count.c2; c++) { patch[key(c)] = ''; rows[r][key(c)] = '' }
      await db.doc('rows/' + rows[r].id).update(patch)
    }
    paint()
  }
  async function fillDown() {
    if (!selection || selection.r1 === selection.r2) return
    for (let r = selection.r1 + 1; r <= selection.r2; r++) {
      const patch = {}, fmt = { ...(rows[r]._fmt || {}) }
      for (let c = selection.c1; c <= selection.c2; c++) {
        const delta = r - selection.r1, source = String(raw(c, selection.r1))
        const v = source[0] === '=' ? source.replace(/(\$?)([A-Z])(\$?)(\d+)/gi, (_, ca, col, ra, row) => ca + col + ra + (ra ? row : +row + delta)) : source
        patch[key(c)] = v !== '' && !isNaN(+v) ? +v : v
        fmt[key(c)] = { ...format(c, selection.r1) }
      }
      patch._fmt = fmt
      Object.assign(rows[r], patch)
      await db.doc('rows/' + rows[r].id).update(patch)
    }
    draw()
  }
  const rowData = row => { const { id, ...data } = row; return data }
  async function insertRow(below = false) {
    const r = below ? (here()?.r ?? rows.length - 1) : rows.length - 1
    const before = rows[r]?.pos ?? 0, after = rows[r + 1]?.pos ?? before + 1
    await db.collection('rows').add({ pos: (before + after) / 2 || 1 })
  }
  async function deleteRow() {
    const r = here()?.r
    if (r == null || !rows[r] || !confirm(`Delete row ${r + 1}?`)) return
    await db.doc('rows/' + rows[r].id).delete()
    selection = null
  }
  async function insertColumn(below = false) {
    const at = below ? (here()?.c ?? cols.length - 1) : cols.length - 1
    if (cols.length >= 26) return
    const names = [...cols]; names.splice(at + 1, 0, 'Column ' + key(at + 1).toUpperCase())
    for (const row of rows) {
      const data = rowData(row), styles = { ...(data._fmt || {}) }
      for (let c = cols.length - 1; c > at; c--) { data[key(c + 1)] = data[key(c)] ?? ''; styles[key(c + 1)] = styles[key(c)] || {}; delete data[key(c)]; delete styles[key(c)] }
      data[key(at + 1)] = ''; data._fmt = styles
      await db.doc('rows/' + row.id).set(data)
    }
    await meta.update({ cols: names })
    locate(at + 1, here()?.r ?? 0)
  }
  async function deleteColumn() {
    const at = here()?.c
    if (at == null || cols.length < 2 || !confirm(`Delete column ${key(at).toUpperCase()} and its contents?`)) return
    const names = cols.filter((_, c) => c !== at)
    for (const row of rows) {
      const data = rowData(row), styles = { ...(data._fmt || {}) }
      for (let c = at; c < cols.length - 1; c++) { data[key(c)] = data[key(c + 1)] ?? ''; styles[key(c)] = styles[key(c + 1)] || {} }
      delete data[key(cols.length - 1)]; delete styles[key(cols.length - 1)]; data._fmt = styles
      await db.doc('rows/' + row.id).set(data)
    }
    await meta.update({ cols: names })
    locate(Math.min(at, names.length - 1), here()?.r ?? 0)
  }

  // Toolbar actions all operate on the selected cell or rectangular range.
  if (!snapshot) {
  for (const b of document.querySelectorAll('[data-style]')) b.onclick = () => {
    const k = b.dataset.style
    const toggle = f => { if (['b', 'i', 'u', 'wrap'].includes(k)) f[k] = !f[k]; else if (k === 'clear') for (const key of Object.keys(f)) delete f[key]; else f.align = k }
    restyle(toggle)
  }
  document.getElementById('numfmt').onchange = e => restyle(f => (f.nf = e.target.value === 'plain' ? '' : e.target.value))
  for (const id of ['color', 'bg']) document.getElementById(id).oninput = e => restyle(f => (f[id] = e.target.value))
  document.getElementById('fill').onclick = fillDown
  document.getElementById('clear').onclick = clear
  document.getElementById('row').onclick = e => insertRow(e.shiftKey)
  document.getElementById('rowdel').onclick = deleteRow
  document.getElementById('col').onclick = e => insertColumn(e.shiftKey)
  document.getElementById('coldel').onclick = deleteColumn
  document.getElementById('fx').onkeydown = e => {
    if (e.key !== 'Enter' || !here()) return
    e.preventDefault()
    const { c, r } = here(); write(c, r, e.target.value.trim()).then(() => cells.find(([, cc, rr]) => cc === c && rr === r)?.[0].focus())
  }

  function csvDownload() {
    // Text a spreadsheet program would run as a formula is exported as text.
    const q = v => ((v = typeof v === 'string' && /^[=+\-@\t\r]/.test(v) && isNaN(v) ? "'" + v : String(v)), /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v)
    const text = [cols, ...rows.map((_, r) => cols.map((_, c) => value(c, r)))].map(l => l.map(q).join(',')).join('\n')
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
    $('a', { href: url, download: 'sheet.csv' }).click()
    setTimeout(() => URL.revokeObjectURL(url), 60000)
  }
  document.getElementById('csv').onclick = csvDownload

  function parseCSV(text) {
    const out = [[]]; let field = '', quoted = false
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { field += '"'; i++ }
        else if (ch === '"') quoted = false
        else field += ch
      } else if (ch === '"' && !field) quoted = true
      else if (ch === ',') { out.at(-1).push(field); field = '' }
      else if (ch === '\n') { out.at(-1).push(field); field = ''; if (i < text.length - 1) out.push([]) }
      else if (ch !== '\r') field += ch
    }
    out.at(-1).push(field)
    return out
  }
  const importInput = document.getElementById('import')
  document.getElementById('import-button').onclick = () => importInput.click()
  importInput.onchange = async () => {
    const f = importInput.files[0]
    importInput.value = ''
    if (!f || !can || !confirm('Replace this sheet with the CSV file? Versions and agent writes are kept in history.')) return
    const data = parseCSV(await f.text()).filter(row => row.some(v => v !== ''))
    if (!data.length || data[0].length > 26) return alert('The CSV needs at least one row and no more than 26 columns.')
    for (const row of rows) await db.doc('rows/' + row.id).delete()
    await meta.set({ cols: data[0] })
    for (let r = 1; r < data.length; r++) {
      const row = { pos: r }
      data[r].forEach((v, c) => { if (key(c)) row[key(c)] = v !== '' && !isNaN(+v) ? +v : v })
      await db.collection('rows').add(row)
    }
  }
  }

  for (const el of document.querySelectorAll('[data-edit]')) el.hidden = !can
  if (snapshot) {
    cols = snapshot.meta?.cols || ['A', 'B', 'C']
    rows = (snapshot.rows || []).map(row => ({ id: row.id, ...row.data }))
    draw()
  } else {
    meta.onSnapshot(s => { cols = s.data()?.cols || ['A', 'B', 'C']; draw() })
    db.collection('rows').orderBy('pos').onSnapshot(s => { rows = s.docs.map(d => ({ id: d.id, ...d.data() })); if (!selection && rows.length) locate(0, 0); draw() })
  }
})()
