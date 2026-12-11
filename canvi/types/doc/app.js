// Document: one HTML fragment, project/doc.html, shown as a page and edited in
// place. A person writes here; an agent publishes the same file. Whoever saves
// second is told, and the version they replaced stays in the history.
(async () => {
  const [art, user] = await Promise.all(['artifact', 'user'].map(n => claude.use(n)))
  const doc = document.getElementById('doc'), el = id => document.getElementById(id)
  if (!art) return void (doc.textContent = 'Open this document in Canvi.')
  document.head.append(Object.assign(document.createElement('base'), { href: 'project/' })) // img/x.png resolves inside project/
  canvi.pictures = () => [doc] // Save takes the writing, without the bar
  const status = s => (el('status').textContent = s)
  const esc = s => String(s).replace(/[&<>"]/g, c => '&#' + c.charCodeAt(0) + ';')
  // What is saved is what the browser holds, less what it only needs while someone types.
  let selectedMedia
  const read = () => {
    const copy = doc.cloneNode(true)
    copy.querySelectorAll('figure[data-embed]').forEach(figure => {
      const button = document.createElement('button'), service = figure.dataset.embed === 'vimeo' ? 'Vimeo' : 'YouTube'
      button.type = 'button'; button.className = 'embed-button'
      button.innerHTML = `<b>▶</b><small>Play on ${service}<br>Loads from ${service} only when you choose.</small>`
      figure.replaceChildren(button)
    })
    copy.querySelectorAll('iframe').forEach(frame => frame.remove())
    copy.querySelectorAll('.media-selected').forEach(el => el.classList.remove('media-selected'))
    return copy.innerHTML.replace(/<(\/?)strike>/g, '<$1s>').replace(/\u200b/g, '').replace(/&nbsp;(?=<(b|i|code)>)|(?<=<\/(b|i|code)>)&nbsp;(?=[^\s&<])/g, ' ')
  }
  const heading = () => (doc.querySelector('h1')?.textContent || '').trim().slice(0, 120)
  const canEdit = (await user.me()).canEdit
  let version, clean = '', title = '', follows = false, timer, chain = Promise.resolve()
  const queue = fn => (chain = chain.then(fn).catch(e => status('Not saved: ' + e.message)))

  // The caret is remembered as a count of characters, so it survives the
  // document being replaced under it.
  const caretAt = () => {
    const s = getSelection()
    if (!s.rangeCount || !doc.contains(s.anchorNode)) return -1
    const r = document.createRange()
    r.selectNodeContents(doc)
    r.setEnd(s.anchorNode, s.anchorOffset)
    return r.toString().length
  }
  const caretTo = n => {
    const w = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT)
    for (let t = w.nextNode(); t && n >= 0; n -= t.length, t = w.nextNode()) if (n <= t.length) return getSelection().collapse(t, n)
  }

  // A document nobody has written yet opens on its title. While the title on
  // the page and the name of the document are the same, they stay the same.
  async function pull() {
    const info = await art.info(), html = await fetch('doc.html', { cache: 'no-store' }).then(r => (r.ok ? r.text() : ''))
    const at = caretAt(), unnamed = /^Untitled/.test(info.title)
    version = info.version
    document.title = title = info.title
    doc.innerHTML = html || `<h1>${unnamed ? '<br>' : esc(title)}</h1><p><br></p>`
    clean = read()
    follows = unnamed || heading() === title
    html || !canEdit ? caretTo(at) : (doc.focus(), getSelection().collapse(doc.children[+!unnamed], 0))
    status((canEdit ? 'Saved' : 'View only') + ' · v' + version)
  }
  async function save() {
    const html = read(), h = heading()
    if (html === clean) return
    status('Saving…')
    let over = ''
    for (;;) {
      try {
        version = (await art.write({ 'project/doc.html': html }, { base: version })).version
        break
      } catch (e) {
        if (e.code !== 'conflict') throw e
        over = ` over v${(version = (await art.info()).version)}, which is kept in the history`
      }
    }
    clean = html
    status(`Saved · v${version}${over}`)
    if (follows && h && h !== title && (follows = (await art.info()).title === title)) await art.rename((title = h)).catch(() => {}) // named by hand since: the name is left alone
  }
  art.onVersion(ev => queue(() => (ev.data.head <= version ? null : read() !== clean ? save() : pull())))

  if (canEdit) doc.contentEditable = 'true'
  addEventListener('focus', () => canEdit && document.activeElement === document.body && doc.focus()) // the keyboard, when the page is given it, goes to the writing
  await pull()
  if (!canEdit) return
  document.execCommand('defaultParagraphSeparator', false, 'p')
  const changed = () => { status('Unsaved changes'); clearTimeout(timer); timer = setTimeout(() => queue(save), 800) }
  const exec = (cmd, arg) => document.execCommand(cmd, false, arg)
  const sel = () => getSelection()
  // The nearest element of a kind around the caret, and the block the caret is in.
  const up = q => {
    const n = sel().anchorNode, e = (n?.nodeType === 1 ? n : n?.parentElement)?.closest(q)
    return e && e !== doc && doc.contains(e) ? e : null
  }
  const block = () => up('p,h1,h2,h3,li,blockquote,pre,td,th')
  const typed = b => { // what stands between the start of the block and the caret
    const r = document.createRange()
    r.selectNodeContents(b)
    r.setEnd(sel().anchorNode, sel().anchorOffset)
    return r
  }
  const wipe = r => (sel().removeAllRanges(), sel().addRange(r), r.collapsed || exec('delete'))
  const into = n => n && sel().collapse(n, 0)
  const make = (tag, html = '<br>') => Object.assign(document.createElement(tag), { innerHTML: html })

  // ---- what can be done to the writing. The bar, the "/" menu, the keys and
  // the marks typed at the start of a line all run the same things.
  const list = ol => { // the browser puts a new list inside the paragraph it was made from; it belongs in its place
    exec(ol ? 'insertOrderedList' : 'insertUnorderedList')
    const p = up('ul,ol')?.parentNode, { anchorNode, anchorOffset } = sel()
    if (p?.tagName === 'P') p.replaceWith(...p.childNodes), sel().collapse(anchorNode, anchorOffset)
  }
  const setBlock = tag => {
    const l = up('ul,ol')
    if (l) list(l.tagName === 'OL')
    exec('formatBlock', tag)
  }
  // A checklist is a bulleted list whose items are tasks: <li data-todo>, and <li data-todo="done"> once ticked.
  const bullets = todo => () => {
    const items = () => [...doc.querySelectorAll('ul > li')].filter(li => sel().containsNode(li, true))
    if (!up('ul')) list()
    else if (items().every(li => li.hasAttribute('data-todo') === todo)) return list() // the same again takes the list off
    for (const li of items()) todo ? li.hasAttribute('data-todo') || li.setAttribute('data-todo', '') : li.removeAttribute('data-todo')
    changed()
  }
  const link = () => {
    const a = up('a'), url = prompt('Link to', a?.getAttribute('href') || 'https://')
    if (url === null) return
    if (a) sel().selectAllChildren(a)
    if (!/^(https?|mailto):/.test(url)) return exec('unlink')
    sel().isCollapsed ? exec('insertHTML', `<a href="${esc(url)}">${esc(url)}</a>`) : exec('createLink', url)
  }
  const code = () => {
    const c = up('code')
    if (c) return c.replaceWith(...c.childNodes), changed()
    if (!sel().isCollapsed) exec('insertHTML', `<code>${esc(sel())}</code>\u200b`) // followed by something, or the browser drops the element
  }
  const table = () => { // three by three, with the caret in its first cell
    exec('insertHTML', `<table data-new><tbody><tr>${'<th><br></th>'.repeat(3)}</tr>${`<tr>${'<td><br></td>'.repeat(3)}</tr>`.repeat(2)}</tbody></table>`)
    const t = doc.querySelector('table[data-new]')
    t?.removeAttribute('data-new')
    if (t && !t.nextElementSibling) t.after(make('p'))
    into(t?.rows[0].cells[0])
  }
  const acts = {
    p: () => setBlock('p'), h1: () => setBlock('h1'), h2: () => setBlock('h2'), h3: () => setBlock('h3'), blockquote: () => setBlock('blockquote'), pre: () => setBlock('pre'),
    ul: bullets(false), todo: bullets(true), ol: () => list(true), link, code, table,
    hr: () => exec('insertHTML', '<hr><p><br></p>'), image: () => el('file').click(), embed: () => openEmbed(),
  }
  const run = name => (doc.focus(), acts[name] ? acts[name]() : exec(name))

  // A table grows and shrinks from the cell the caret is in.
  const cells = {
    'row+': c => c.parentNode.after(make('tr', '<td><br></td>'.repeat(c.parentNode.cells.length))),
    'col+': c => [...c.closest('table').rows].forEach(r => r.cells[c.cellIndex]?.after(make(r.cells[c.cellIndex].tagName))),
    'row-': c => c.parentNode.remove(),
    'col-': c => [...c.closest('table').rows].forEach(r => r.cells[c.cellIndex]?.remove()),
  }
  const reshape = how => {
    const c = up('td,th'), t = c?.closest('table'), i = c?.cellIndex + (how === 'col+'), row = c?.parentNode.rowIndex + (how === 'row+')
    if (!c) return
    cells[how](c)
    if (!t.rows.length || !t.rows[0].cells.length) t.remove()
    else into(t.rows[Math.min(row, t.rows.length - 1)].cells[Math.min(i, t.rows[0].cells.length - 1)]) // the caret goes to what was added, or stays where something was taken away
    changed()
  }

  // ---- the bar
  const ico = d => `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`
  const ICON = {
    undo: 'M3 6.5h6.5a3.5 3.5 0 0 1 0 7H6M3 6.5l3-3M3 6.5l3 3', redo: 'M13 6.5H6.5a3.5 3.5 0 0 0 0 7H10M13 6.5l-3-3M13 6.5l-3 3',
    p: 'M3 4h10M8 4v9', h1: 'M2.5 4v8M7.5 4v8M2.5 8h5M10.5 6.5l2-1.5v7', h2: 'M2.5 4v8M7.5 4v8M2.5 8h5M10.3 6.3a1.7 1.7 0 1 1 3 1.3L10.3 12h3.2', h3: 'M2.5 4v8M7.5 4v8M2.5 8h5M10.3 5h3l-1.7 2.6a2 2 0 1 1-1.6 3.2',
    ul: 'M6.5 4h7M6.5 8h7M6.5 12h7M3 4h.01M3 8h.01M3 12h.01', ol: 'M7 4h6.5M7 8h6.5M7 12h6.5M2.5 3.5l1-.5v3M2.3 10.2c.6-.8 2.2-.5 1.6.7L2.3 13h2',
    todo: 'M2.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9 4.5h4.5M9 11.5h4.5M3.6 11.5l.8.8 1.2-1.5', blockquote: 'M3 3.5v9M6.5 5h7M6.5 8h7M6.5 11h4.5',
    pre: 'M5.5 5l-3 3 3 3M10.5 5l3 3-3 3', code: 'M5 4.5L2 8l3 3.5M11 4.5L14 8l-3 3.5M9 3.5l-2 9', link: 'M6.7 9.3a2.7 2.7 0 0 0 3.8 0l2.2-2.2a2.7 2.7 0 1 0-3.8-3.8l-.7.7M9.3 6.7a2.7 2.7 0 0 0-3.8 0L3.3 8.9a2.7 2.7 0 1 0 3.8 3.8l.7-.7',
    image: 'M2.5 3.5h11v9h-11zM2.5 10.5l3-3 2.5 2.5 2-2 3.5 3.5M10.5 6h.01', embed: 'M6 3.5l7 4.5-7 4.5z', table: 'M2.5 3.5h11v9h-11zM2.5 6.5h11M2.5 9.5h11M6.2 3.5v9M9.8 3.5v9', hr: 'M2.5 8h11M5 4.5h6M5 11.5h6',
  }
  const BLOCKS = [['p', 'Text'], ['h1', 'Title', '#'], ['h2', 'Heading', '##'], ['h3', 'Subheading', '###'], ['ul', 'Bulleted list', '-'], ['ol', 'Numbered list', '1.'], ['todo', 'Checklist', '[]'],
    ['blockquote', 'Quote', '>'], ['pre', 'Code', '```'], ['table', 'Table'], ['image', 'Picture / video'], ['embed', 'YouTube / Vimeo'], ['hr', 'Divider', '---']]
  const btn = (name, tip, html) => `<button data-cmd="${name}" title="${tip}">${html || ico(ICON[name])}</button>`
  el('status').insertAdjacentHTML('beforebegin', btn('undo', 'Undo (Ctrl+Z)') + btn('redo', 'Redo (Ctrl+Shift+Z)') + '<i></i>' +
    `<select id="block" title="Paragraph style">${['p', 'h1', 'h2', 'h3', 'blockquote', 'pre'].map(t => `<option value="${t}">${BLOCKS.find(b => b[0] === t)[1]}`).join('')}</select>` +
    btn('bold', 'Bold (Ctrl+B)', '<b>B</b>') + btn('italic', 'Italic (Ctrl+I)', '<i>I</i>') + btn('underline', 'Underline (Ctrl+U)', '<u>U</u>') + btn('strikeThrough', 'Strikethrough (Ctrl+Shift+X)', '<s>S</s>') + btn('code', 'Inline code (Ctrl+E)') + btn('link', 'Link (Ctrl+K)') + '<i></i>' +
    btn('ul', 'Bulleted list') + btn('ol', 'Numbered list') + btn('todo', 'Checklist') + '<i></i>' + btn('image', 'Picture or video') + btn('embed', 'Embed YouTube or Vimeo') + btn('table', 'Table') + btn('hr', 'Divider') +
    `<span id="media-tools" hidden><i></i>${[['small', '45%'], ['medium', '75%'], ['wide', 'Full width'], ['left', 'Left'], ['right', 'Right'], ['delete', 'Remove']].map(([k, t]) => `<button data-media="${k}">${t}</button>`).join('')}</span>` +
    `<span id="cells" hidden><i></i>${[['row+', '+ Row'], ['col+', '+ Column'], ['row-', '− Row'], ['col-', '− Column']].map(([k, t]) => `<button data-cell="${k}">${t}</button>`).join('')}</span>`)
  el('bar').hidden = false
  el('bar').addEventListener('mousedown', e => e.target.closest('button') && e.preventDefault()) // a press on the bar leaves the selection where it is
  el('bar').addEventListener('click', e => {
    const b = e.target.closest('button')
    if (b) b.dataset.cell ? reshape(b.dataset.cell) : b.dataset.media ? restyleMedia(b.dataset.media) : run(b.dataset.cmd)
  })
  el('block').onchange = e => run(e.target.value)
  // The bar shows what the caret is in.
  const STATE = { ul: () => up('ul > li:not([data-todo])'), todo: () => up('li[data-todo]'), ol: () => up('ol'), code: () => up('code'), link: () => up('a') }
  const reflect = () => {
    if (!doc.contains(sel().anchorNode)) return
    for (const b of el('bar').querySelectorAll('[data-cmd]')) b.classList.toggle('on', !!(STATE[b.dataset.cmd] ? STATE[b.dataset.cmd]() : /^(bold|italic|underline|strikeThrough)$/.test(b.dataset.cmd) && document.queryCommandState(b.dataset.cmd)))
    el('block').value = up('h1,h2,h3,blockquote,pre')?.tagName.toLowerCase() || 'p'
    el('cells').hidden = !up('td,th')
    hint()
  }
  document.addEventListener('selectionchange', reflect)

  // ---- an empty line says what it could be
  const HINT = { H1: 'Title', H2: 'Heading', H3: 'Subheading', P: 'Write, or type / for a list, a table, a picture…' }
  function hint() {
    const b = block(), h = el('hint'), show = b && HINT[b.tagName] && !b.textContent && sel().isCollapsed && b.parentNode === doc
    if ((h.hidden = !show)) return
    const r = b.getBoundingClientRect(), s = getComputedStyle(b)
    h.textContent = HINT[b.tagName]
    Object.assign(h.style, { left: r.left + scrollX + 'px', top: r.top + scrollY + 'px', font: s.font, letterSpacing: s.letterSpacing })
  }

  // ---- the "/" menu: on a line that holds only a slash and a few letters
  let pick = 0, shutOn = null
  const found = () => {
    const b = block(), m = b?.tagName === 'P' && sel().isCollapsed && /^\/([a-z ]*)$/i.exec(b.textContent)
    if (!m) shutOn = null
    return m && shutOn !== b ? BLOCKS.filter(x => x[1].toLowerCase().includes(m[1].toLowerCase())) : []
  }
  function drawMenu() {
    const items = found(), m = el('menu')
    if ((m.hidden = !items.length)) return
    pick = Math.min(pick, items.length - 1)
    m.innerHTML = items.map(([k, name, mark], i) => `<button data-k="${k}" class="${i === pick ? 'on' : ''}">${ico(ICON[k])}<span>${name}</span>${mark ? `<kbd>${mark}</kbd>` : ''}</button>`).join('')
    const r = block().getBoundingClientRect(), below = r.bottom + scrollY + 4
    Object.assign(m.style, { left: Math.max(8, Math.min(r.left + scrollX, innerWidth - 240)) + 'px', top: (r.bottom + m.offsetHeight + 8 > innerHeight && r.top > m.offsetHeight ? r.top + scrollY - m.offsetHeight - 4 : below) + 'px' })
    m.querySelector('.on')?.scrollIntoView({ block: 'nearest' })
  }
  const choose = k => {
    const r = document.createRange()
    r.selectNodeContents(block())
    wipe(r)
    run(k)
    drawMenu()
  }
  el('menu').addEventListener('mousedown', e => {
    e.preventDefault()
    const b = e.target.closest('button')
    if (b) choose(b.dataset.k)
  })

  // ---- marks typed at the start of a line, as in Markdown: "# ", "- ", "1. ", "[] ", "> ", "``` ", "--- "
  const MARK = Object.fromEntries(BLOCKS.filter(b => b[2]).map(b => [b[2], b[0]])), INLINE = [[/\*\*([^*]+)\*\*$/, 'b'], [/(?<![*\w])\*([^*\s][^*]*)\*$/, 'i'], [/`([^`]+)`$/, 'code']]
  MARK['*'] = 'ul'
  const marked = (b, only) => { // a paragraph that so far holds only a mark becomes what the mark stands for
    const t = b?.tagName === 'P' && b.parentNode === doc && typed(b).toString().replace(/\u00a0/g, ' ').trimEnd(), k = t && (!only || only.includes(t)) && MARK[t]
    return k ? (wipe(typed(b)), run(k), true) : false
  }
  doc.addEventListener('input', e => {
    changed()
    const b = block(), t = sel().anchorNode, at = sel().anchorOffset
    if (e.inputType === 'insertParagraph' && b?.tagName === 'LI') b.previousElementSibling?.hasAttribute('data-todo') ? b.setAttribute('data-todo', '') : b.removeAttribute('data-todo') // after a task comes a task, not yet done
    if (e.inputType === 'insertText' && e.data === ' ' && marked(b)) return
    if (e.inputType === 'insertText' && t?.nodeType === 3 && !up('pre,code')) for (const [re, tag] of INLINE) { // **bold**, *italic*, `code`: the closing mark turns the words
      const m = re.exec(t.data.slice(0, at))
      if (!m) continue
      const r = document.createRange()
      r.setStart(t, m.index)
      r.setEnd(t, at)
      sel().removeAllRanges()
      sel().addRange(r)
      exec('insertHTML', `<${tag}>${esc(m[1])}</${tag}>\u200b`) // the caret lands after the words, not in them
      break
    }
    if (doc.lastElementChild?.matches('table,pre,hr')) doc.append(make('p')) // there is always a line to write on after a table, a code block or a divider
    const { anchorNode, anchorOffset } = sel() // the browser styles some edits by hand (a heading made "not bold", two lines joined); a document has no such styling
    for (const x of doc.querySelectorAll('span,font,[style]')) x.matches('span,font') ? (x.replaceWith(...x.childNodes), sel().collapse(anchorNode, anchorOffset)) : x.removeAttribute('style')
    drawMenu()
    hint()
  })

  // ---- keys
  const KEYS = { KeyK: 'link', KeyE: 'code', '+KeyX': 'strikeThrough', '+Digit7': 'ol', '+Digit8': 'ul', '+Digit9': 'todo' } // with Ctrl; "+" is Shift
  doc.addEventListener('keydown', e => {
    const mod = e.ctrlKey || e.metaKey, b = block(), items = el('menu').hidden ? [] : found(), key = KEYS[(e.shiftKey ? '+' : '') + e.code]
    const stop = fn => (e.preventDefault(), fn())
    if (items.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') return stop(() => ((pick = (pick + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length), drawMenu()))
      if (e.key === 'Enter' || e.key === 'Tab') return stop(() => choose(items[pick][0]))
      if (e.key === 'Escape') return stop(() => ((shutOn = b), drawMenu()))
    }
    if (mod && e.altKey && /^Digit[0-3]$/.test(e.code)) return stop(() => run(['p', 'h1', 'h2', 'h3'][e.code[5]]))
    if (mod && e.key === 's') return stop(() => (clearTimeout(timer), queue(save)))
    if (mod && !e.altKey && key) return stop(() => run(key))
    if (e.key === 'Tab') {
      const c = up('td,th'), all = c && [...c.closest('table').querySelectorAll('td,th')]
      return stop(() => {
        if (c && !e.shiftKey && c === all.at(-1)) return reshape('row+'), into(c.parentNode.nextElementSibling.cells[0])
        if (c) return into(all[all.indexOf(c) + (e.shiftKey ? -1 : 1)])
        if (up('li')) return exec(e.shiftKey ? 'outdent' : 'indent')
        if (up('pre')) exec('insertText', '  ')
      })
    }
    if (!b || mod || e.shiftKey || !sel().isCollapsed) return
    const text = typed(b).toString(), empty = !b.textContent.trim(), plain = /^(P|LI|TD|TH)$/.test(b.tagName)
    if (e.key === 'Enter') {
      if (marked(b, ['```', '---'])) return e.preventDefault()
      if (b.tagName === 'PRE') return stop(() => { // code is text, so its lines end in a newline; Enter on an empty last line leaves the block
        const rest = b.textContent.slice(text.length), nl = document.createTextNode(rest ? '\n' : '\n\n') // a last line shows only when a newline follows it
        if (!text.trim() || !text.endsWith('\n') || !/^\n?$/.test(rest)) return sel().getRangeAt(0).insertNode(nl), sel().collapse(nl, 1), changed()
        const p = make('p')
        b.textContent = b.textContent.replace(/\n+$/, '')
        b.after(p)
        into(p)
        changed()
      })
      if (empty && !plain) return stop(() => run('p')) // Enter on an empty heading or quote makes it plain text
    }
    if (e.key === 'Backspace' && !text && !plain && (b.tagName !== 'PRE' || empty)) return stop(() => run('p'))
  })
  // A checklist item is ticked by its box, which is drawn to the left of the item.
  const box = e => e.target.matches?.('li[data-todo]') && e.offsetX < 0
  doc.addEventListener('mousedown', e => box(e) && e.preventDefault())
  doc.addEventListener('click', e => {
    const a = e.target.closest?.('a[href]')
    if (box(e)) e.target.setAttribute('data-todo', e.target.getAttribute('data-todo') ? '' : 'done'), changed()
    else if (a && (e.ctrlKey || e.metaKey) && /^(https?|mailto):/.test(a.href)) parent.postMessage({ canvi: 'open', url: a.href }, '*') // a link is followed with Ctrl held; a plain click edits it
  })

  // ---- pictures and video: each upload becomes a file of the artifact
  const selectMedia = figure => {
    selectedMedia?.classList.remove('media-selected')
    selectedMedia = figure
    selectedMedia?.classList.add('media-selected')
    el('media-tools').hidden = !figure
  }
  const restyleMedia = how => {
    const figure = selectedMedia
    if (!figure) return
    if (how === 'delete') { figure.remove(); selectMedia(null); changed(); return }
    figure.classList.remove('size-small', 'size-medium', 'align-left', 'align-right')
    if (['small', 'medium', 'left', 'right'].includes(how)) figure.classList.add((how === 'left' || how === 'right' ? 'align-' : 'size-') + how)
    changed()
  }
  doc.addEventListener('click', e => selectMedia(e.target.closest('figure')))
  const loadEmbed = figure => {
    const id = figure?.dataset.id || '', kind = figure?.dataset.embed
    if (!/^[A-Za-z0-9_-]{6,20}$|^[0-9]{6,12}$/.test(id)) return
    const frame = document.createElement('iframe')
    frame.src = kind === 'vimeo' ? 'https://player.vimeo.com/video/' + id : 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1'
    frame.title = kind === 'vimeo' ? 'Vimeo video' : 'YouTube video'
    frame.allow = 'accelerometer; autoplay; encrypted-media; picture-in-picture'
    frame.allowFullscreen = true
    figure.replaceChildren(frame)
    selectMedia(figure)
  }
  doc.addEventListener('click', e => { const button = e.target.closest('.embed-button'); if (button) loadEmbed(button.closest('[data-embed]')) })
  let embedRange
  function openEmbed() {
    const selection = getSelection()
    embedRange = selection.rangeCount && doc.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : null
    el('embed-error').hidden = true
    el('embed-url').value = ''
    el('embed-dialog').showModal()
    el('embed-url').focus()
  }
  el('embed-cancel').onclick = () => el('embed-dialog').close()
  const addEmbed = () => {
    let url
    try { url = new URL(el('embed-url').value.trim()) } catch { el('embed-error').textContent = 'Enter a YouTube or Vimeo URL.'; el('embed-error').hidden = false; return }
    let kind, id
    if (url.protocol === 'https:' && /(^|\.)youtu\.be$/.test(url.hostname)) { kind = 'youtube'; id = url.pathname.split('/')[1] }
    else if (url.protocol === 'https:' && /(^|\.)(www\.)?youtube\.com$/.test(url.hostname)) { kind = 'youtube'; id = url.searchParams.get('v') || url.pathname.match(/\/(?:embed|shorts|live)\/([^/]+)/)?.[1] }
    else if (url.protocol === 'https:' && /(^|\.)vimeo\.com$/.test(url.hostname)) { kind = 'vimeo'; id = url.pathname.match(/(?:video\/)?(\d{6,12})(?:\/|$)/)?.[1] }
    const valid = kind === 'vimeo' ? /^\d{6,12}$/.test(id || '') : /^[A-Za-z0-9_-]{6,20}$/.test(id || '')
    if (!valid) { el('embed-error').textContent = 'That is not a supported YouTube or Vimeo link.'; el('embed-error').hidden = false; return }
    el('embed-dialog').close()
    if (embedRange?.commonAncestorContainer.isConnected) {
      doc.focus(); sel().removeAllRanges(); sel().addRange(embedRange)
    } else {
      const p = make('p'); doc.append(p); into(p)
    }
    embedRange = null
    const label = kind === 'vimeo' ? 'Vimeo' : 'YouTube'
    exec('insertHTML', `<figure class="media-embed size-medium" data-embed="${kind}" data-id="${id}"><button class="embed-button" type="button"><b>▶</b><small>Play on ${label}<br>Loads from ${label} only when you choose.</small></button><figcaption></figcaption></figure><p><br></p>`)
    changed()
  }
  el('embed-add').onclick = addEmbed
  el('embed-url').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); addEmbed() } }
  async function mediaFile(f) {
    const video = f.type.startsWith('video/'), dir = video ? 'media/' : 'img/'
    const base = dir + (f.name || (video ? 'video.mp4' : 'picture.png')).replace(/[^A-Za-z0-9.-]+/g, '-'), bytes = new Uint8Array(await f.arrayBuffer())
    let bin = '', name = base
    for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode(...bytes.subarray(i, i + 32768))
    await queue(async () => {
      const have = (await art.info()).files
      for (let i = 2; have['project/' + name]; i++) name = base.replace(/(\.[^.]*)?$/, `-${i}$1`)
      version = (await art.write({ ['project/' + name]: { base64: btoa(bin) } }, { base: version })).version
    })
    doc.focus()
    exec('insertHTML', video ? `<figure class="media size-medium"><video src="${name}" controls preload="metadata" playsinline></video><figcaption></figcaption></figure><p><br></p>` : `<figure class="media size-medium"><img src="${name}"><figcaption></figcaption></figure><p><br></p>`)
    changed()
  }
  const pictures = async files => { for (const f of files) if (/^(image|video)\//.test(f.type)) await mediaFile(f) }
  el('file').onchange = e => pictures([...e.target.files]).then(() => (e.target.value = ''))
  doc.addEventListener('drop', e => {
    if (![...e.dataTransfer.files].some(f => /^(image|video)\//.test(f.type))) return
    e.preventDefault()
    const r = document.caretRangeFromPoint?.(e.clientX, e.clientY)
    if (r) sel().removeAllRanges(), sel().addRange(r)
    pictures([...e.dataTransfer.files])
  })

  // ---- paste: what comes from elsewhere is reduced to what a document holds
  const KEEP = new Set('H1 H2 H3 P UL OL LI BLOCKQUOTE PRE CODE TABLE THEAD TBODY TR TH TD B I U S A BR HR'.split(' '))
  const SWAP = { STRONG: 'B', EM: 'I', STRIKE: 'S', DEL: 'S', H4: 'H3', H5: 'H3', H6: 'H3' }, BLOCK = 'p,div,h1,h2,h3,h4,h5,h6,ul,ol,table,pre,blockquote,hr'
  function tidy(html) {
    const walk = n => {
      for (const c of [...n.childNodes]) {
        if (c.nodeType !== 1 && c.nodeType !== 3) c.remove()
        if (c.nodeType !== 1) continue
        if (/^(SCRIPT|STYLE|META|LINK|TITLE|HEAD|IFRAME|OBJECT|SVG|MATH|NOSCRIPT|TEMPLATE|BUTTON|INPUT|SELECT|TEXTAREA|IMG|PICTURE|VIDEO|AUDIO|CANVAS)$/i.test(c.tagName)) { c.remove(); continue }
        walk(c)
        const st = c.getAttribute('style') || '', bold = /font-weight:\s*(bold|[6-9]00)/.test(st)
        let tag = SWAP[c.tagName] || c.tagName
        if (tag === 'SPAN') tag = bold ? 'B' : /font-style:\s*italic/.test(st) ? 'I' : ''
        if (tag === 'DIV' && !c.querySelector(BLOCK)) tag = 'P'
        if (tag === 'B' && /font-weight:\s*(normal|400)/.test(st)) tag = '' // some editors wrap everything in a <b> that is not bold
        const href = c.getAttribute('href') || ''
        if ((tag === 'CODE' && n.tagName === 'PRE') || (tag === 'A' && !/^(https?|mailto):/.test(href))) tag = ''
        if (!KEEP.has(tag)) { c.replaceWith(...c.childNodes); continue }
        const e = document.createElement(tag)
        if (tag === 'A') e.setAttribute('href', href)
        for (const k of ['colspan', 'rowspan', 'data-todo']) if (c.hasAttribute(k) && /^(\d*|done)$/.test(c.getAttribute(k))) e.setAttribute(k, c.getAttribute(k))
        e.append(...c.childNodes)
        c.replaceWith(e)
      }
      return n
    }
    return walk(new DOMParser().parseFromString(html, 'text/html').body).innerHTML
  }
  // Plain text that is written as Markdown, as an agent's answer copied from a terminal is, becomes the document it describes.
  function markdown(text) {
    const span = s => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(?<![*\w])[*_]([^*_\s][^*_]*)[*_](?!\w)/g, '<i>$1</i>')
      .replace(/\[([^\]]+)\]\(((?:https?|mailto):[^)\s]+)\)/g, '<a href="$2">$1</a>')
    const out = [], lines = text.replace(/\r/g, '').split('\n'), row = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i], m = /^(#{1,6})\s+(.*)/.exec(l), li = s => /^\s*(?:[-*+]|\d+[.)])\s+(\[[ xX]?\]\s+)?(.*)/.exec(s)
      if (/^```/.test(l)) {
        const body = []
        while (++i < lines.length && !/^```/.test(lines[i])) body.push(lines[i])
        out.push(`<pre>${esc(body.join('\n'))}</pre>`)
      } else if (m) out.push(`<h${Math.min(3, m[1].length)}>${span(m[2])}</h${Math.min(3, m[1].length)}>`)
      else if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l)) out.push('<hr>')
      else if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] || '') && lines[i + 1].includes('-')) {
        const rows = [`<tr>${row(l).map(c => `<th>${span(c)}</th>`).join('')}</tr>`]
        for (i++; /^\s*\|.*\|\s*$/.test(lines[i + 1] || ''); i++) rows.push(`<tr>${row(lines[i + 1]).map(c => `<td>${span(c)}</td>`).join('')}</tr>`)
        out.push(`<table><tbody>${rows.join('')}</tbody></table>`)
      } else if (li(l)) {
        const ol = /^\s*\d/.test(l), items = []
        for (; i < lines.length && li(lines[i]) && /^\s*\d/.test(lines[i]) === ol; i++) items.push(`<li${li(lines[i])[1] ? ` data-todo="${/x/i.test(li(lines[i])[1]) ? 'done' : ''}"` : ''}>${span(li(lines[i])[2])}</li>`)
        i--
        out.push(ol ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`)
      } else if (/^>\s?/.test(l)) out.push(`<blockquote>${span(l.replace(/^>\s?/, ''))}</blockquote>`)
      else if (l.trim()) {
        const para = [l]
        while (lines[i + 1]?.trim() && !/^(#{1,6}\s|```|>|\s*([-*+]|\d+[.)])\s|\s*\|)/.test(lines[i + 1])) para.push(lines[++i])
        out.push(`<p>${span(para.join(' '))}</p>`)
      }
    }
    return out.join('')
  }
  doc.addEventListener('paste', e => {
    const d = e.clipboardData, html = d.getData('text/html'), text = d.getData('text/plain'), put = h => (e.preventDefault(), exec('insertHTML', h))
    if ([...d.files].some(f => f.type.startsWith('image/'))) return e.preventDefault(), pictures([...d.files])
    if (up('pre,code')) return put(esc(text))
    if (/^(https?:\/\/|mailto:)\S+$/.test(text.trim())) return sel().isCollapsed ? put(`<a href="${esc(text.trim())}">${esc(text.trim())}</a>`) : (e.preventDefault(), exec('createLink', text.trim()))
    if (html) return put(tidy(html))
    if (/^(#{1,6}\s|\s*[-*+]\s|\s*\d+[.)]\s|>|```|\s*\|.*\|\s*$)|\*\*[^*]+\*\*|`[^`]+`|\]\((https?|mailto):/m.test(text)) put(markdown(text))
    else if (/\n/.test(text.trim())) put(text.trim().split(/\n+/).map(l => `<p>${esc(l)}</p>`).join('')) // plain lines are paragraphs
  })
  reflect()
})()
