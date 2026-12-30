// Design canvas: artboards laid out on a pan-and-zoom surface, edited in place.
//
// The content is plain files under project/: canvas.json (where each artboard
// sits, plus notes) and one HTML fragment per artboard. This editor is itself
// just a page. It reads those files, lets a person change them, and writes
// them back as a new version through the artifact capability. An agent
// changes the same files with `canvi publish`; both sides merge by file.

(async () => {
  const $ = (tag, props = {}, ...kids) => {
    const el = Object.assign(document.createElement(tag), props)
    el.append(...kids.flat().filter(k => k != null && k !== false))
    return el
  }
  const [art, db, user] = await Promise.all(['artifact', 'db', 'user'].map(n => claude.use(n)))
  if (!art) return void document.body.append('Open this canvas in Canvi to use the editor.')
  document.head.append($('base', { href: 'project/' })) // artboard URLs resolve inside project/

  const view = document.getElementById('view'), world = document.getElementById('world')
  const panel = document.getElementById('panel'), hoverBox = document.getElementById('hover'), pickBox = document.getElementById('pick'), boardBox = document.getElementById('board-box'), statusEl = document.getElementById('status')
  const me = await user.me(), canEdit = me.canEdit
  const norm = o => JSON.stringify(o, null, 1)
  const text = path => fetch(path, { cache: 'no-store' }).then(r => (r.ok ? r.text() : null))
  const status = s => (statusEl.textContent = s)
  const BASE = ':host{display:block;background:#fff;color:#111;font:16px/1.4 system-ui,sans-serif;text-align:left;overflow:hidden}'
  const PLAY = '<svg viewBox="0 0 16 16" width="1em" height="1em" aria-hidden="true"><path d="M4.5 2.8v10.4L13 8z" fill="currentColor"/></svg>'
  const LINK = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M6.5 9.5 9.5 6.5M5 7 3.8 8.2a2.5 2.5 0 0 0 3.5 3.5L8.5 10.5M11 9l1.2-1.2a2.5 2.5 0 0 0-3.5-3.5L7.5 5.5"/></svg>'
  const SMALL = 120, TINY = 48 // on-screen widths, in px: below SMALL a canvas opens on its first artboard; below TINY an artboard shows no name
  const BLANK = '<div style="padding: 32px; display: flex; flex-direction: column; gap: 12px">\n<h1 style="margin: 0; font-size: 32px">Heading</h1>\n<p style="margin: 0">A line of text.</p>\n</div>\n'
  const PRESETS = [['Phone', 390, 844], ['Desktop', 1280, 800], ['Slide', 1280, 720], ['Letter', 816, 1056]]
  const VIEW_STYLES = ['color', 'backgroundColor', 'fontFamily', 'fontSize', 'fontWeight', 'display', 'flexDirection', 'padding', 'gap', 'borderRadius']

  let index, base, version, tokens = '', tokensHash = null
  const boards = new Map() // file name -> { el, label, host, root, pre, post, hash, dirty, rev }
  const removed = new Set(), locked = new Set()
  let sel = null, selBoard = null, selNote = null, editing = null, hovered = null
  let deck = false, zoom = 1, px = 60, py = 80, undo = [], redo = [], timer

  // ---- files <-> DOM

  // An optional project/tokens.css goes into every artboard, ahead of its own
  // styles, with :root read as :host. It is set as text, so nothing in it can
  // end the <style> and become markup.
  async function loadTokens(info) {
    const hash = info.files['project/tokens.css']?.hash || null
    if (hash === tokensHash) return false
    tokensHash = hash
    tokens = hash ? ((await text('tokens.css')) || '').replace(/(^|[\s,}]):root(?=[\s,{.:])/g, '$1:host') : ''
    return true
  }
  function applyTokens(root) {
    root.querySelector('style[data-tokens]')?.remove()
    if (!tokens) return
    const s = $('style', { textContent: tokens })
    s.dataset.fixed = s.dataset.tokens = ''
    root.firstElementChild.after(s)
  }

  // mount renders one artboard's source into its own shadow root, so its
  // styles cannot touch other artboards or the editor. A claude.ai artboard
  // (<x-dc> template inside a full page) is accepted too: its markup is
  // edited, its wrapper and <helmet> are kept as they are.
  function mount(name, src) {
    let b = boards.get(name)
    if (!b) {
      b = { name: $('span'), host: $('div', { className: 'surface' }), rev: 0 }
      b.label = $('div', { className: 'label' }, b.name, $('button', { className: 'go', title: 'Play from here', ariaLabel: 'Play from here', onpointerdown: e => e.stopPropagation(), onclick: () => playFrom(name), innerHTML: PLAY }))
      b.el = $('div', { className: 'board' }, b.label, b.host)
      b.root = b.host.attachShadow({ mode: 'open' })
      world.append(b.el)
      boards.set(name, b)
      wire(name, b)
    }
    const m = src.match(/^([\s\S]*?<x-dc>)([\s\S]*)(<\/x-dc>[\s\S]*)$/i)
    let body = src, fixed = ''
    b.pre = b.post = ''
    if (m) {
      const h = m[2].match(/^\s*<helmet>([\s\S]*?)<\/helmet>/i)
      b.pre = m[1] + (h ? h[0] : '')
      b.post = m[3]
      body = m[2].slice(h ? h[0].length : 0)
      fixed = h ? `<span data-fixed hidden>${h[1].replace(/(^|[\s,}])body(?=[\s,{.:])/g, '$1:host')}</span>` : ''
    }
    b.root.innerHTML = `<style data-fixed>${BASE}</style>${fixed}${body}`
    removed.delete(name)
    applyTokens(b.root)
    for (const l of b.root.querySelectorAll('link[href^="https://fonts.googleapis.com/"]')) // fonts only register at document level
      if (!document.head.querySelector(`link[href="${l.href}"]`)) document.head.append(l.cloneNode())
    return b
  }

  function serialize(name) {
    const b = boards.get(name), t = document.createElement('template')
    for (const n of b.root.childNodes) if (!n.dataset?.fixed) t.content.append(n.cloneNode(true))
    t.content.querySelectorAll('[data-fixed]').forEach(n => n.remove())
    t.content.querySelectorAll('[contenteditable]').forEach(n => n.removeAttribute('contenteditable'))
    return b.pre + t.innerHTML + b.post
  }

  function layout() {
    for (const [name, b] of boards) {
      const f = index.boards[name]
      if (!f) { b.el.remove(); boards.delete(name); continue }
      Object.assign(b.el.style, { left: f.x + 'px', top: f.y + 'px', zIndex: index.order.indexOf(name) })
      Object.assign(b.host.style, { width: f.w + 'px', height: f.h + 'px' })
      b.name.textContent = f.title || name.replace(/(\.dc)?\.html$/, '')
      b.el.classList.toggle('tiny', f.w * zoom < TINY) // too small on screen to hold a name
    }
    world.querySelectorAll('.note').forEach(n => n.remove())
    for (const [id, n] of Object.entries(index.notes)) {
      const el = $('div', { className: 'note ' + (n.kind === 'title1' ? 'title1' : 'sticky ' + (n.fill || 'yellow')), textContent: n.text })
      Object.assign(el.style, { left: n.x + 'px', top: n.y + 'px', width: n.kind === 'title1' ? '' : (n.w || 220) + 'px', transform: `scale(${n.s || 1})` })
      el.onpointerdown = e => drag(e, moveTo(n), () => select(null, null, id))
      el.ondblclick = () => canEdit && type(el, () => change(() => (n.text = el.innerText)))
      el.dataset.id = id
      world.append(el)
    }
    world.style.transform = `translate(${px}px,${py}px) scale(${zoom})`
    world.style.setProperty('--z', zoom) // labels keep their size on screen at any zoom
    document.getElementById('zoom').textContent = Math.round(zoom * 100) + '%'
    document.title = index.title || 'Design'
  }

  async function load() {
    const info = await art.info()
    version = info.version
    deck = info.type === 'slides' // a deck is a canvas whose artboards are slides, in order
    index = { title: info.title, boards: {}, order: [], notes: {}, ...JSON.parse((await text('canvas.json')) || '{}') }
    index.order = [...new Set([...index.order, ...Object.keys(index.boards)])].filter(n => index.boards[n])
    base = norm(index)
    await loadTokens(info)
    await Promise.all(index.order.map(async name => (mount(name, (await text(name)) || BLANK).hash = info.files['project/' + name]?.hash)))
    layout()
    open()
  }

  // ---- saving

  // Every write is pinned to the version this editor last saw. If someone
  // else (a person, or an agent) published in between, the write is refused,
  // the editor merges, and tries again.
  let chain = Promise.resolve()
  const queue = fn => (chain = chain.then(fn).catch(e => status('Not saved: ' + e.message)))

  // A step of undo or redo holds the index, and the one artboard a change
  // touched as a file, so an artboard deleted or added comes and goes whole.
  const snapshot = name => ({ index: norm(index), name, src: boards.has(name) ? serialize(name) : null })
  function pushUndo(name) {
    undo.push(snapshot(name))
    redo = []
  }
  function restore(from, to) {
    const u = from.pop()
    if (!u) return
    to.push(snapshot(u.name))
    index = JSON.parse(u.index)
    if (u.src) { removed.delete(u.name); mount(u.name, u.src) }
    else if (u.name) removed.add(u.name)
    select(null)
    touch(u.name)
  }

  function change(fn, name) {
    if (!canEdit) return
    pushUndo(name)
    fn()
    touch(name)
  }
  function touch(name) {
    const b = name && boards.get(name)
    if (b) { b.dirty = true; b.rev++ }
    layout()
    props()
    status('Unsaved changes')
    clearTimeout(timer)
    timer = setTimeout(() => queue(save), 700)
  }

  async function save() {
    const files = {}, revs = new Map()
    for (const [name, b] of boards) if (b.dirty) { files['project/' + name] = serialize(name); revs.set(name, b.rev) }
    for (const name of removed) if (!boards.has(name)) files['project/' + name] = null
    const idx = norm(index)
    if (idx !== base) files['project/canvas.json'] = idx
    if (!Object.keys(files).length) return status('Saved · v' + version)
    status('Saving…')
    try {
      const r = await art.write(files, { base: version })
      version = r.version
      base = idx
      removed.clear()
      for (const [name, rev] of revs) {
        const b = boards.get(name)
        if (!b) continue
        b.hash = r.files['project/' + name]?.hash
        b.dirty = b.rev !== rev
      }
      status('Saved · v' + version)
    } catch (e) {
      if (e.code !== 'conflict') throw e
      await merge()
      return save()
    }
  }

  // merge brings in the live version. Artboards merge by file: one changed
  // only upstream is reloaded, one changed only here is kept, and one changed
  // on both sides keeps theirs in place with mine saved beside it. The index
  // merges by key against the last common version.
  async function merge() {
    const info = await art.info(), theirs = { boards: {}, order: [], notes: {}, ...JSON.parse((await text('canvas.json')) || '{}') }, was = JSON.parse(base)
    for (const part of ['boards', 'notes']) {
      const out = { ...theirs[part] }
      for (const k of new Set([...Object.keys(index[part]), ...Object.keys(was[part] || {})])) {
        const mine = index[part][k]
        if (norm(mine) !== norm(was[part]?.[k])) mine === undefined ? delete out[k] : (out[k] = mine)
      }
      index[part] = out
    }
    if (index.title === was.title) index.title = theirs.title
    index.order = [...new Set([...theirs.order, ...index.order, ...Object.keys(index.boards)])].filter(n => index.boards[n])
    base = norm({ ...index, ...theirs })
    if (await loadTokens(info)) for (const b of boards.values()) applyTokens(b.root)
    for (const name of [...index.order]) {
      const b = boards.get(name), hash = info.files['project/' + name]?.hash
      if (!hash || (b && b.hash === hash)) continue
      if (b?.dirty) {
        const copy = fresh(name.replace(/(\.dc)?\.html$/, '-mine')), f = index.boards[name]
        index.boards[copy] = { ...f, y: f.y + f.h + 120, title: (f.title || name) + ' (my edit)' }
        index.order.push(copy)
        mount(copy, serialize(name)).dirty = true
      }
      Object.assign(mount(name, (await text(name)) || BLANK), { hash, dirty: false })
    }
    version = info.version
    undo = []; redo = []
    select(null)
    layout()
  }

  art.onVersion(ev => queue(async () => {
    if (ev.data.head <= version) return
    await merge()
    await save()
  }))

  // ---- selection and editing

  // What the agent is told about the selection: where it is in the artboard's
  // file (a selector counted as the file has it, without the editor's own
  // elements), its markup, its box in artboard pixels, and how it looks.
  function domPath(el) {
    const parts = []
    for (let n = el; n; n = n.parentElement) {
      if (n.id) { parts.unshift('#' + CSS.escape(n.id)); break }
      let k = 1
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === n.tagName && !s.hasAttribute('data-fixed')) k++
      parts.unshift(`${n.localName}:nth-of-type(${k})`)
    }
    return parts.join(' > ')
  }
  function viewData(name) {
    const f = index.boards[name]
    if (!sel?.isConnected) return { board: name, tag: null, text: '', box: f && { x: 0, y: 0, w: f.w, h: f.h } }
    const cs = getComputedStyle(sel), r = sel.getBoundingClientRect(), o = boards.get(name).host.getBoundingClientRect()
    return {
      board: name, tag: sel.localName, text: (sel.innerText || '').slice(0, 200), path: domPath(sel),
      html: sel.outerHTML.replace(/\s+contenteditable="[^"]*"/g, '').slice(0, 400),
      box: { x: Math.round((r.left - o.left) / zoom), y: Math.round((r.top - o.top) / zoom), w: Math.round(r.width / zoom), h: Math.round(r.height / zoom) },
      style: Object.fromEntries(VIEW_STYLES.map(k => [k, cs[k]])),
    }
  }

  function select(el, name, note) {
    if (editing) editing.blur()
    sel = el || null
    selBoard = name || null
    selNote = note || null
    hovered = null
    for (const [k, b] of boards) b.el.classList.toggle('active', selBoard === k)
    props()
    clearTimeout(select.t) // tell the agent what the person is pointing at
    if (db && name) select.t = setTimeout(() => db.doc(`users/${me.id}/view`).set(viewData(name)).catch(() => {}), 500)
  }

  function type(el, done) {
    editing = el
    el.contentEditable = 'plaintext-only'
    el.focus()
    el.onblur = () => {
      el.removeAttribute('contenteditable')
      el.onblur = editing = null
      done()
    }
  }

  function wire(name, b) {
    b.label.onpointerdown = e => {
      if (!e.button && !editing) select(null, name)
      drag(e, moveTo(index.boards[name]))
    }
    b.host.addEventListener('click', e => {
      e.preventDefault() // a link must never navigate the editor away
      const path = e.composedPath(), el = path[0].nodeType === 1 ? path[0] : path[1]
      const link = path.find(n => n.tagName === 'A')?.getAttribute('href')
      if (!canEdit) return void playFrom(name) // a viewer clicks a wireframe to play it
      if (editing !== el) select(el === b.host ? null : el, name)
    })
    b.host.addEventListener('pointermove', e => { const el = e.composedPath()[0]; hovered = el === b.host ? null : el })
    b.host.addEventListener('pointerleave', () => (hovered = null))
    b.host.addEventListener('dblclick', e => {
      const el = e.composedPath()[0]
      if (!canEdit || el === b.host || el.nodeType !== 1 || el.tagName === 'IMG') return
      pushUndo(name)
      type(el, () => touch(name))
    })
  }

  // drag follows a pointer that went down on something: `to` gets how far it
  // has gone, in canvas pixels, and changes the index to match.
  function drag(e, to, onClick) {
    if (e.button || editing) return
    e.stopPropagation()
    const x0 = e.clientX, y0 = e.clientY
    let moved = false
    const move = m => {
      if (!canEdit || (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 4)) return
      if (!moved) pushUndo()
      moved = true
      to((m.clientX - x0) / zoom, (m.clientY - y0) / zoom, m)
      layout()
    }
    const up = () => {
      removeEventListener('pointermove', move)
      removeEventListener('pointerup', up)
      removeEventListener('pointercancel', up)
      moved ? touch() : onClick?.()
    }
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
    addEventListener('pointercancel', up)
  }
  const moveTo = pos => {
    const { x, y } = pos
    return (dx, dy) => { pos.x = Math.round(x + dx); pos.y = Math.round(y + dy) }
  }

  const fresh = stem => {
    let n = 1, name = stem + '.html'
    while (index.boards[name]) name = `${stem}-${++n}.html`
    return name
  }
  function addBoard() {
    const right = Math.max(0, ...Object.values(index.boards).map(f => f.x + f.w + 80))
    const name = fresh(deck ? 'Slide' : 'Board'), like = index.boards[selBoard || index.order.at(-1)] || (deck ? { w: 1280, h: 720 } : { w: 640, h: 400 })
    change(() => {
      index.boards[name] = { x: right, y: 0, w: like.w, h: like.h }
      index.order.push(name)
      mount(name, BLANK)
    }, name)
    select(null, name)
    focus(name)
  }
  function dupBoard() { // the copy comes next in order, and at the end of its row on the canvas
    const name = selBoard, f = index.boards[name], stem = name.replace(/(\.dc)?\.html$/, ''), copy = fresh(stem + '-copy')
    const x = Math.max(...Object.values(index.boards).filter(o => o.y < f.y + f.h && o.y + o.h > f.y).map(o => o.x + o.w + 80))
    change(() => {
      index.boards[copy] = { ...f, x, title: (f.title || stem) + ' copy' }
      deck ? index.order.push(copy) : index.order.splice(index.order.indexOf(name) + 1, 0, copy)
      mount(copy, serialize(name))
    }, copy)
    select(null, copy)
    reveal(copy)
  }
  function addNote() {
    const id = 'n' + Date.now().toString(36)
    // A note is added at the size it reads at on screen, however far out the canvas is zoomed.
    change(() => (index.notes[id] = { x: Math.round((80 - px) / zoom), y: Math.round((80 - py) / zoom), w: 220, s: Math.max(1, +(1.25 / zoom).toFixed(1)), text: 'Note', fill: 'yellow' }))
    select(null, null, id)
  }
  function insert(html) {
    if (!selBoard) return status('Select an artboard or an element first')
    const b = boards.get(selBoard), into = sel && !['IMG', 'P', 'H1', 'H2', 'H3', 'SPAN', 'A', 'BUTTON'].includes(sel.tagName) ? sel : sel?.parentNode || b.root
    change(() => {
      const t = document.createElement('template')
      t.innerHTML = html
      const el = t.content.firstElementChild
      into.append(el)
      sel = el
    }, selBoard)
  }
  async function upload(file, done) {
    const name = 'img/' + file.name.replace(/[^A-Za-z0-9.-]+/g, '-')
    const bytes = new Uint8Array(await file.arrayBuffer())
    let bin = ''
    for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768))
    await queue(async () => {
      const r = await art.write({ ['project/' + name]: { base64: btoa(bin) } }, { base: version })
      version = r.version
    })
    done(name)
  }

  // ---- the properties panel

  const field = (label, value, set, type = 'text') => $('label', { className: 'field' }, $('span', { textContent: label }), $('input', { type, value: value ?? '', onchange: e => set(e.target.value) }))
  const button = (label, onclick, on) => $('button', { textContent: label, onclick, className: on ? 'on' : '' })
  const chips = (label, kids) => $('div', { className: 'field' }, $('span', { textContent: label }), $('div', { className: 'row chips' }, kids))
  // A swatch shows the computed colour, rgb(r, g, b) or rgb(r g b / a); transparent, or a colour space it cannot show, is black.
  const hex = c => {
    const m = c.match(/^rgba?\(([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:[, /]+([\d.]+))?/)
    return '#' + (m && m[4] !== '0' ? m.slice(1, 4) : [0, 0, 0]).map(n => Math.round(n).toString(16).padStart(2, '0')).join('')
  }
  const STYLES = [['Font size', 'fontSize'], ['Weight', 'fontWeight'], ['Padding', 'padding'], ['Margin', 'margin'], ['Gap', 'gap'], ['Radius', 'borderRadius'], ['Width', 'width'], ['Height', 'height']]

  function props() {
    const kids = []
    const f = selBoard && index.boards[selBoard], n = selNote && index.notes[selNote]
    if (!canEdit) kids.push($('p', { textContent: 'You can view this canvas. Click a link in an artboard to follow it.' }))
    else if (sel) {
      const edit = fn => change(fn, selBoard), put = (prop, v) => edit(() => (sel.style[prop] = v))
      const up = []
      for (let e = sel; e; e = e.parentElement) up.unshift(e)
      const cs = getComputedStyle(sel), flex = /flex/.test(cs.display), dir = flex ? cs.flexDirection.replace('-reverse', '') : cs.display
      const color = (label, prop, now) => $('label', { className: 'field' }, $('span', { textContent: label }), $('div', { className: 'color-in' },
        $('input', { value: sel.style[prop], onchange: e => put(prop, e.target.value) }),
        $('input', { type: 'color', value: hex(now), ariaLabel: label + ' swatch', onchange: e => put(prop, e.target.value) })))
      const align = (label, prop, last) => chips(label, [['Start', 'flex-start'], ['Center', 'center'], ['End', 'flex-end'], last].map(([l, v]) => button(l, () => put(prop, v), cs[prop] === v)))
      kids.push(
        $('div', { className: 'crumbs' }, button(f?.title || selBoard, () => select(null, selBoard)),
          up.flatMap(e => [$('span', { textContent: '›' }), button(e.localName, () => select(e, selBoard), e === sel)])),
        $('div', { className: 'row' }, button('Edit text', () => sel.tagName !== 'IMG' && (pushUndo(selBoard), type(sel, () => touch(selBoard))))),
        sel.children.length > 0 && $('div', { className: 'row chips' }, [...sel.children].slice(0, 12).map(c => // a child shows on the canvas while its chip is pointed at
          Object.assign(button(c.localName, () => select(c, selBoard)), { title: (c.innerText || '').trim().slice(0, 40), onpointerenter: () => (hovered = c), onpointerleave: () => (hovered = null) }))),
        sel.tagName === 'A' && $('label', { className: 'field' }, $('span', { textContent: 'Links to' }), $('select', { onchange: e => edit(() => sel.setAttribute('href', e.target.value)) },
          [sel.getAttribute('href') || '', ...index.order].map(o => $('option', { value: o, textContent: o || '(nothing)', selected: o === sel.getAttribute('href') })))),
        sel.tagName === 'IMG' && [field('Image', sel.getAttribute('src'), v => edit(() => sel.setAttribute('src', v))),
          $('input', { type: 'file', accept: 'image/*', onchange: e => e.target.files[0] && upload(e.target.files[0], src => edit(() => sel.setAttribute('src', src))) }),
          field('Description', sel.alt, v => edit(() => (sel.alt = v)))],
        color('Color', 'color', cs.color),
        color('Background', 'background', cs.backgroundColor),
        chips('Layout', [['Block', 'block', ''], ['Row', 'flex', 'row'], ['Col', 'flex', 'column']].map(([l, d, fd]) =>
          button(l, () => edit(() => Object.assign(sel.style, { display: d, flexDirection: fd })), dir === (fd || d)))),
        flex && [align('Justify', 'justifyContent', ['Between', 'space-between']), align('Align', 'alignItems', ['Stretch', 'stretch'])],
        STYLES.map(([label, prop]) => field(label, sel.style[prop], v => put(prop, v))),
        $('label', { className: 'field tall' }, $('span', { textContent: 'Style' }), $('textarea', { value: sel.getAttribute('style') || '', rows: 4, onchange: e => edit(() => sel.setAttribute('style', e.target.value)) })),
        $('div', { className: 'row' }, button('Earlier', () => sel.previousElementSibling && edit(() => sel.previousElementSibling.before(sel))),
          button('Later', () => sel.nextElementSibling && edit(() => sel.nextElementSibling.after(sel))),
          button('Duplicate', () => edit(() => sel.after(sel.cloneNode(true)))),
          button('Delete', del)))
    } else if (f) {
      const name = selBoard
      kids.push($('h4', { textContent: (deck ? 'Slide ' : 'Artboard ') + name }),
        field('Title', f.title, v => change(() => (f.title = v))),
        $('div', { className: 'dims' }, field('Width', f.w, v => resize(name, 'w', v), 'number'), field('Height', f.h, v => resize(name, 'h', v), 'number'),
          $('button', { className: 'lock', title: 'Lock aspect ratio', innerHTML: LINK, onclick: toggleLock })),
        !deck && $('div', { className: 'row presets' }, PRESETS.map(([label, w, h]) => Object.assign(button(label, () => change(() => Object.assign(f, { w, h })), f.w === w && f.h === h), { title: `${w} × ${h}` }))),
        $('div', { className: 'row' }, button('Show', () => focus(name)), button('Play', () => playFrom(name)), button('Duplicate', dupBoard), button(deck ? 'Delete slide' : 'Delete artboard', del)))
    } else if (n) {
      kids.push($('h4', { textContent: 'Note' }),
        $('label', { className: 'field' }, $('span', { textContent: 'Kind' }), $('select', { onchange: e => change(() => (e.target.value ? (n.kind = 'title1') : delete n.kind)) },
          $('option', { value: '', textContent: 'Sticky', selected: !n.kind }), $('option', { value: 'title1', textContent: 'Row title', selected: n.kind === 'title1' }))),
        !n.kind && $('label', { className: 'field' }, $('span', { textContent: 'Colour' }), $('select', { onchange: e => change(() => (n.fill = e.target.value)) },
          ['yellow', 'gray', 'blue', 'green', 'pink'].map(c => $('option', { value: c, textContent: c, selected: c === (n.fill || 'yellow') })))),
        field('Size', n.s || 1, v => change(() => (n.s = Math.min(40, Math.max(.5, +v || 1)))), 'number'),
        $('p', { textContent: 'Double-click the note to edit its text.' }), button('Delete note', del))
    } else {
      kids.push($('h4', { textContent: 'Canvas' }), field('Title', index.title, v => change(() => (index.title = v))),
        $('p', { textContent: 'Click an element to select it, double-click to edit its text. Drag an artboard by its name. Scroll to pan, Ctrl+scroll or two fingers to zoom.' }))
    }
    if (canEdit && selBoard) kids.push($('h4', { textContent: 'Add' }), $('div', { className: 'row' },
      button('Text', () => insert('<p style="margin: 0">Text</p>')),
      button('Box', () => insert('<div style="padding: 16px; border-radius: 8px; background: #eeeeee">Box</div>')),
      button('Link', () => insert('<a href="" style="color: inherit">Link</a>')),
      button('Image', () => insert('<img src="" alt="" style="max-width: 100%">'))))
    panel.replaceChildren(...kids.flat().filter(Boolean))
    const on = locked.has(selBoard) // the lock here and the one on the canvas show the same
    for (const b of document.querySelectorAll('.lock')) { b.classList.toggle('on', on); b.ariaPressed = on }
    sizes()
  }

  function del() {
    if (sel) change(() => { const next = sel.parentElement; sel.remove(); sel = next }, selBoard)
    else if (selBoard && confirm(`Delete the ${deck ? 'slide' : 'artboard'} ${selBoard}?`)) {
      const name = selBoard
      change(() => {
        delete index.boards[name]
        index.order = index.order.filter(o => o !== name)
        removed.add(name)
      }, name)
      select(null)
    } else if (selNote) { const id = selNote; change(() => delete index.notes[id]); select(null) }
  }

  // ---- view: pan, zoom, keys

  function fit(names = index.order) {
    const fs = names.map(n => index.boards[n]).filter(Boolean)
    if (names === index.order) for (const n of Object.values(index.notes)) fs.push({ x: n.x, y: n.y, w: (n.kind ? n.text.length * 40 : n.w || 220) * (n.s || 1), h: (n.kind ? 72 : 120) * (n.s || 1) })
    if (!fs.length) return
    const x0 = Math.min(...fs.map(f => f.x)), y0 = Math.min(...fs.map(f => f.y)) - 30
    const x1 = Math.max(...fs.map(f => f.x + f.w)), y1 = Math.max(...fs.map(f => f.y + f.h))
    const pad = view.clientWidth <= 720 ? 24 : 80
    zoom = Math.min(1, (view.clientWidth - pad) / (x1 - x0), (view.clientHeight - pad) / (y1 - y0))
    px = (view.clientWidth - (x1 - x0) * zoom) / 2 - x0 * zoom
    py = (view.clientHeight - (y1 - y0) * zoom) / 2 - y0 * zoom
    layout()
  }
  const focus = name => fit([name])
  function reveal(name) { // at the same zoom, pan only if the artboard is off screen: centred, or from its top left if larger
    const f = index.boards[name], pad = 40, vw = view.clientWidth, vh = view.clientHeight
    if (f.x * zoom + px >= pad && (f.x + f.w) * zoom + px <= vw - pad && f.y * zoom + py >= pad && (f.y + f.h) * zoom + py <= vh - pad) return
    px = Math.max(pad, (vw - f.w * zoom) / 2) - f.x * zoom
    py = Math.max(pad, (vh - f.h * zoom) / 2) - f.y * zoom
    layout()
  }
  // A canvas opens showing everything. When that would leave the artboards too
  // small to read (a long deck, a phone), it opens on the first one instead.
  // Until the person moves the view it follows the screen: a turned phone,
  // or a panel that opens, shows the same thing at the new size.
  let opened
  function open() {
    fit()
    const first = index.boards[index.order[0]]
    if (first && first.w * zoom < SMALL) focus(index.order[0])
    opened = [zoom, px, py].join()
  }
  new ResizeObserver(() => opened === [zoom, px, py].join() && open()).observe(view)
  const zoomBy = (k, cx = view.clientWidth / 2, cy = view.clientHeight / 2) => {
    const z = Math.min(4, Math.max(0.05, zoom * k))
    px = cx - (cx - px) * (z / zoom)
    py = cy - (cy - py) * (z / zoom)
    zoom = z
    layout()
  }
  view.addEventListener('wheel', e => {
    e.preventDefault()
    if (e.ctrlKey || e.metaKey) zoomBy(Math.exp(-e.deltaY * 0.002), e.offsetX, e.offsetY)
    else { px -= e.deltaX; py -= e.deltaY; layout() }
  }, { passive: false })
  view.addEventListener('pointerdown', e => {
    if (e.target !== view && e.target !== world) return
    const x0 = e.clientX - px, y0 = e.clientY - py
    const move = m => { px = m.clientX - x0; py = m.clientY - y0; layout() }
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up) }
    addEventListener('pointermove', move)
    addEventListener('pointerup', up)
    select(null)
  })
  // Two fingers anywhere on the canvas move and scale it, as on a map. While
  // they are down, nothing under them is dragged.
  const fingers = new Map()
  let grip, pinched
  view.addEventListener('pointerdown', e => e.pointerType === 'touch' && (fingers.set(e.pointerId, e), fingers.size === 2 && (pinched = true), (grip = null)), true)
  addEventListener('pointermove', e => {
    if (!fingers.has(e.pointerId)) return
    fingers.set(e.pointerId, e)
    if (pinched) e.stopPropagation()
    if (fingers.size !== 2) return
    const [a, b] = [...fingers.values()], r = view.getBoundingClientRect()
    const now = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1, x: (a.clientX + b.clientX) / 2 - r.left, y: (a.clientY + b.clientY) / 2 - r.top }
    if (grip) { px += now.x - grip.x; py += now.y - grip.y; zoomBy(now.d / grip.d, now.x, now.y) }
    grip = now
  }, true)
  for (const t of ['pointerup', 'pointercancel']) addEventListener(t, e => { fingers.delete(e.pointerId); grip = null; pinched &&= fingers.size > 0 }, true)
  // What Save takes: the selected artboard, or else the canvas as it stands. A
  // PDF with nothing selected holds every artboard, one to a page.
  canvi.pictures = kind => (selBoard ? [boards.get(selBoard).host] : kind === 'pdf' ? index.order.map(n => boards.get(n).host) : [view])
  addEventListener('keydown', e => {
    if (editing) return void (e.key === 'Escape' && editing.blur())
    if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return
    if (cur) {
      if (e.key === 'Escape') return stop()
      if (e.key === 'Backspace') return back()
      return void step(/^(ArrowRight|ArrowDown|PageDown| )$/.test(e.key) ? 1 : /^(ArrowLeft|ArrowUp|PageUp)$/.test(e.key) ? -1 : 0)
    }
    if (e.key === 'Escape') select(sel?.parentElement, sel ? selBoard : null)
    if ((e.key === 'Delete' || e.key === 'Backspace') && canEdit) del()
    if (canEdit && (e.ctrlKey || e.metaKey) && /^[yz]$/i.test(e.key)) { // Ctrl+Z undoes; Ctrl+Shift+Z or Ctrl+Y redoes
      e.preventDefault()
      e.key.toLowerCase() === 'z' && !e.shiftKey ? restore(undo, redo) : restore(redo, undo)
    }
  })

  // ---- size: handles on the selected artboard's edges and corners, and its
  // width and height under it to type in. A handle moves the edges it names;
  // the others stay put. A locked ratio, or Shift on a corner, keeps the
  // proportions.
  const sizeW = document.getElementById('size-w'), sizeH = document.getElementById('size-h')
  function resize(name, axis, v) {
    const f = index.boards[name], raw = Number(v)
    if (!f || !Number.isFinite(raw) || raw <= 0) return
    let nw = f.w, nh = f.h
    if (locked.has(name)) {
      const k = Math.max(raw / f[axis], 40 / f.w, 40 / f.h)
      nw = Math.round(f.w * k); nh = Math.round(f.h * k)
    } else if (axis === 'w') nw = Math.max(40, Math.round(raw))
    else nh = Math.max(40, Math.round(raw))
    if (nw !== f.w || nh !== f.h) change(() => Object.assign(f, { w: nw, h: nh }))
  }
  function toggleLock() {
    locked.has(selBoard) ? locked.delete(selBoard) : locked.add(selBoard)
    props()
  }
  function sizes() {
    const f = selBoard && index.boards[selBoard]
    if (f) for (const [i, v] of [[sizeW, f.w], [sizeH, f.h]]) if (i !== document.activeElement) i.value = v
  }
  for (const [i, axis] of [[sizeW, 'w'], [sizeH, 'h']]) {
    let name // the artboard typed for, even if a click elsewhere selects another before this one is done
    i.onfocus = () => { name = selBoard; i.select() }
    i.onkeydown = e => {
      if (e.key === 'Escape') i.value = ''
      if (e.key === 'Enter' || e.key === 'Escape') i.blur()
    }
    i.onblur = () => { resize(name, axis, i.value); sizes() }
  }
  Object.assign(boardBox.querySelector('.lock'), { innerHTML: LINK, onclick: toggleLock })
  boardBox.onpointerdown = e => {
    const edge = e.target.dataset.edge, name = selBoard, f = index.boards[name]
    if (!edge || !f) return
    const { x, y, w, h } = f
    drag(e, (dx, dy, m) => {
      let nw = edge.includes('e') ? w + dx : edge.includes('w') ? w - dx : w
      let nh = edge.includes('s') ? h + dy : edge.includes('n') ? h - dy : h
      if (locked.has(name) || (edge[1] && m.shiftKey)) { // the side dragged leads; on a corner, the one dragged further
        const sx = nw / w, sy = nh / h
        const s = edge[1] ? (Math.abs(sy - 1) > Math.abs(sx - 1) ? sy : sx) : /[ns]/.test(edge) ? sy : sx
        const k = Math.max(s, 40 / w, 40 / h)
        nw = w * k; nh = h * k
      }
      f.w = Math.max(40, Math.round(nw))
      f.h = Math.max(40, Math.round(nh))
      if (edge.includes('w')) f.x = x + w - f.w
      if (edge.includes('n')) f.y = y + h - f.h
      sizes()
    })
  }
  // The hover ring, selection outline, and handles follow the canvas through pans, zooms and edits.
  ;(function outline() {
    const b = selBoard && boards.get(selBoard), noteEl = selNote && world.querySelector(`[data-id="${selNote}"]`), v = view.getBoundingClientRect()
    for (const [box, el] of [
      [hoverBox, canEdit && !editing && hovered?.isConnected && hovered !== sel && hovered],
      [pickBox, sel?.isConnected ? sel : b?.host || noteEl],
      [boardBox, canEdit && !editing && b?.host],
    ]) {
      box.hidden = !el
      if (!el) continue
      const r = el.getBoundingClientRect()
      Object.assign(box.style, { left: r.left - v.left + 'px', top: r.top - v.top + 'px', width: r.width + 'px', height: r.height + 'px' })
    }
    requestAnimationFrame(outline)
  })()

  // ---- Play: one artboard at a time, filling the screen, its links clickable,
  // as a prototype. Started from an artboard's ▶, from Play (the selected
  // artboard, else the first), or by a viewer clicking any artboard.
  const player = document.getElementById('player'), stage = document.getElementById('stage')
  let cur = null, trail = [], shownHost = null
  function playFrom(name) {
    if (!boards.has(name)) return
    if (editing) editing.blur()
    trail = []
    cur = null
    player.hidden = false
    document.body.classList.add('playing')
    if (deck) document.documentElement.requestFullscreen?.().catch(() => {})
    show(name)
  }
  function stop() {
    cur = null
    player.hidden = true
    document.body.classList.remove('playing')
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  }
  function show(name, going = 'on') {
    if (going === 'on' && cur && cur !== name) trail.push(cur)
    cur = name
    const host = $('div', { className: 'frame' }), root = host.attachShadow({ mode: 'open' })
    root.append(...[...boards.get(name).root.childNodes].map(n => n.cloneNode(true)),
      $('style', { textContent: ':host(.hint) a[href]{outline:2px solid rgba(70,120,255,.85);outline-offset:2px;border-radius:2px}' }))
    root.querySelectorAll('[contenteditable]').forEach(n => n.removeAttribute('contenteditable'))
    host.addEventListener('click', e => {
      e.preventDefault()
      const href = e.composedPath().find(n => n.tagName === 'A')?.getAttribute('href')
      const to = href && href.replace(/^\.\//, '').split('#')[0]
      if (to && boards.has(to)) return show(to)
      if (href && /^https?:/.test(href)) return void open(href, '_blank', 'noopener')
      host.classList.remove('hint') // like Figma: a click on nothing shows where the links are
      void host.offsetWidth
      host.classList.add('hint')
      clearTimeout(show.t)
      show.t = setTimeout(() => host.classList.remove('hint'), 700)
    })
    stage.replaceChildren(host)
    shownHost = host
    place()
    const i = index.order.indexOf(name)
    document.getElementById('p-title').textContent = index.boards[name].title || name.replace(/(\.dc)?\.html$/, '')
    document.getElementById('p-count').textContent = `${i + 1} / ${index.order.length}`
    document.getElementById('p-back').disabled = !trail.length
    document.getElementById('p-prev').disabled = i <= 0
    document.getElementById('p-next').disabled = i >= index.order.length - 1
  }
  function place() { // the artboard at the largest size that fits, centred
    if (!cur || !shownHost) return
    const f = index.boards[cur], pad = innerWidth <= 720 ? 0 : 32
    const k = Math.min((stage.clientWidth - pad * 2) / f.w, (stage.clientHeight - pad * 2) / f.h)
    Object.assign(shownHost.style, { width: f.w + 'px', height: f.h + 'px', transform: `translate(-50%,-50%) scale(${k})` })
  }
  const back = () => trail.length && show(trail.pop(), 'back')
  const step = d => {
    const i = index.order.indexOf(cur), to = index.order[Math.min(index.order.length - 1, Math.max(0, i + d))]
    if (d && to !== cur) show(to)
  }
  { // a swipe sideways steps, as on a phone's photo viewer
    let x0 = null
    stage.addEventListener('pointerdown', e => (x0 = e.clientX))
    stage.addEventListener('pointerup', e => {
      const dx = x0 == null ? 0 : e.clientX - x0
      x0 = null
      if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1)
    })
  }
  document.getElementById('p-close').onclick = stop
  document.getElementById('p-back').onclick = back
  document.getElementById('p-prev').onclick = () => step(-1)
  document.getElementById('p-next').onclick = () => step(1)
  addEventListener('resize', place) // going full screen, or turning a phone
  document.addEventListener('fullscreenchange', () => !document.fullscreenElement && deck && cur && stop())
  document.getElementById('add-board').onclick = addBoard
  document.getElementById('add-note').onclick = addNote
  document.getElementById('fit').onclick = () => fit()
  document.getElementById('in').onclick = () => zoomBy(1.25)
  document.getElementById('out').onclick = () => zoomBy(0.8)
  const playBtn = document.getElementById('play')
  playBtn.onclick = () => playFrom(selBoard || index.order[0])
  document.body.classList.toggle('readonly', !canEdit)

  await load()
  if (deck) { document.getElementById('add-board').textContent = 'Add slide'; playBtn.textContent = 'Present' }
  props()
  status(canEdit ? 'Saved · v' + version : 'View only · v' + version)
})()
