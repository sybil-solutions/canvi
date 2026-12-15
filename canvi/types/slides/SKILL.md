# Slides

A deck is a design canvas whose artboards are the slides. A person edits them
in the browser (click to select, double-click to retype, styles in the panel)
and presses **Present** to show one slide at a time; the arrow keys move
through them. You write the same files as for a design canvas, under
`project/`.

`project/canvas.json`:

```json
{"title": "Q4 review",
 "boards": {"01-title.html": {"x": 0, "y": 0, "w": 1280, "h": 720, "title": "Title"},
            "02-numbers.html": {"x": 1360, "y": 0, "w": 1280, "h": 720, "title": "Numbers"}},
 "order": ["01-title.html", "02-numbers.html"],
 "notes": {}}
```

- Every slide is 1280×720. Lay them in one row, left to right, 80 px apart
  (`x` = 1360 × position). `order` is the presenting order.
- `notes` holds stickies beside the row: use them for speaker notes or open
  questions (`{"x": 0, "y": 800, "w": 400, "text": "...", "fill": "yellow"}`).
- Keep every key you are not changing.

`project/NN-name.html`, one per slide: an HTML fragment.

```html
<style>
:host { background: #101418; color: #f2f0ea; font-family: Inter, system-ui, sans-serif }
</style>
<div style="height: 100%; box-sizing: border-box; padding: 72px 88px; display: flex; flex-direction: column; justify-content: center; gap: 24px">
<p style="margin: 0; font-size: 22px; letter-spacing: 3px; color: #8fa8ff">Q4 REVIEW</p>
<h1 style="margin: 0; font-size: 84px; line-height: 1.02">Revenue grew 18%</h1>
<p style="margin: 0; font-size: 30px; color: #b9b5aa">Three things drove it, and one thing held it back.</p>
</div>
```

Rules that matter:

- One idea per slide. The title says the point, not the topic.
- Nothing under 24 px. Body text 28 to 36 px, titles 56 px and up.
- Styles a person should be able to change go inline on the element. Use the
  `<style>` block only for `:host` (the slide's background, colour and font).
  Give every slide the same `:host` so the deck reads as one thing. Tokens all
  slides share (`:root { --ink: #111 }`) can go in an optional
  `project/tokens.css`.
- Literal text, no scripts (they do not run). Charts are inline SVG or plain
  elements with inline styles.
- Images go under `project/img/`, referenced as `img/name.png`.
- A link to another slide file is followed while presenting.

```
canvi new slides --title "Q4 review"          # prints the id
mkdir -p deck/project                          # write canvas.json and the slides there
canvi publish deck --id ID --msg "First draft"
```

To revise: `canvi get ID --dir deck` first (people edit by hand), change the
files, `canvi publish deck --id ID`. To remove a slide pass
`--rm project/NN-name.html` and publish a `canvas.json` without it. If the
publish is refused because the deck changed, pull again and redo your change.

"This slide" means what the person selected:
`canvi doc get ID users/<their login>/view` gives the slide and the element:
its text, `path`, `html`, `box` and computed `style`.
