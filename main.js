/// <reference path="./types/gamma/monolith-global.d.ts" />

// Cube editor: three faces of an isometric cube, each holding text stretched to fill it.
// Click a face and type; the colour panel sits underneath.

// ---------------------------------------------------------------- Font

// Oxanium Bold, an MTSDF atlas. The atlas keeps a true distance in alpha, so it is decoded without
// premultiplying, as RGBA
const FONT_DIR = "fonts/oxanium/"
const font = await (async () => {
	const blob = await fetch(FONT_DIR + "atlas.png").then(r => r.blob())
	const bitmap = await createImageBitmap(blob, { ...Gamma.bitmapOpts, premultiplyAlpha: "none", colorSpaceConversion: "none" })
	return Font().chlumsky(FONT_DIR, Texture.from(bitmap, ANISOTROPY | SMOOTH, Formats.RGBA))
})()

// msdf-atlas-gen pads every glyph's box by half the distance range; take it off for the outline
const PAD = font.rangeFactor / 2
const glyph = cp => font.getChar(cp) ?? font.getChar(-1)
const CAP = (g => g.y + g.h - PAD)(glyph(0x48)) // cap height, from "H"
// The smallest box a line is stretched from, so that small characters (. - ") keep a size and place
// of their own rather than filling the face: as tall as an "x", as wide as an "r"
const MIN_H = glyph(0x78).h - 2 * PAD, MIN_W = glyph(0x72).w - 2 * PAD

// ---------------------------------------------------------------- State

const PALETTE = ["#DD0000", "#FF6A00", "#FFC400", "#1FA34A", "#0A7CFF", "#5B2BD6", "#E5308A", "#111111", "#808080", "#FFFFFF"]
const DEFAULTS = { colors: { cube: "#DD0000", text: "#FFFFFF", bg: "#FFFFFF" }, texts: ["BLOB", "KAT", "FLARE"] }
// Settings live in localStorage, one key each: cube.color.<cube|text|bg>, cube.shading, cube.snap,
// cube.face.<i>
const load = key => { try { return localStorage.getItem(key) } catch { return null } }
const store = (key, value) => { try { localStorage.setItem(key, value) } catch {} }

// Settings from before, kept as JSON under one key, move to their own keys once
try {
	const old = JSON.parse(localStorage.getItem("cube-editor"))
	if(old){
		for(const k in old.colors ?? {}) if(load(`cube.color.${k}`) == null) store(`cube.color.${k}`, old.colors[k])
		old.texts?.forEach((t, i) => load(`cube.face.${i}`) == null && store(`cube.face.${i}`, t))
		if(old.shading != null && load("cube.shading") == null) store("cube.shading", old.shading)
		localStorage.removeItem("cube-editor")
	}
} catch {}

const savedShading = parseFloat(load("cube.shading"))
let shading = savedShading >= 0 && savedShading <= 1 ? savedShading : .5 // 0 flat .. 1 strong
let snap = load("cube.snap") != "0" // whether turning the cube snaps to key angles
const hex = {}
for(const k in DEFAULTS.colors) hex[k] = parseHex(load(`cube.color.${k}`) ?? "") ?? DEFAULTS.colors[k]
const colors = { cube: vec4(), text: vec4(), bg: vec4() }
const selColor = vec4(), hintColor = vec4()

function parseHex(s){
	s = s.trim().replace(/^#/, "")
	if(/^[0-9a-f]{3}$/i.test(s)) s = s.replace(/./g, "$&$&")
	return /^[0-9a-f]{6}$/i.test(s) ? "#" + s.toUpperCase() : null
}
function writeHex(v, h){
	const n = parseInt(h.slice(1), 16)
	v.x = (n >> 16 & 255) / 255; v.y = (n >> 8 & 255) / 255; v.z = (n & 255) / 255; v.w = 1
	return v
}
function setColor(key, h){
	hex[key] = h
	writeHex(colors[key], h)
	// Derived colours are premultiplied
	const {x, y, z} = colors.text
	selColor.x = x * .35; selColor.y = y * .35; selColor.z = z * .35; selColor.w = .35
	const bg = colors.bg, light = .299 * bg.x + .587 * bg.y + .114 * bg.z > .5
	hintColor.x = hintColor.y = hintColor.z = light ? 0 : .5; hintColor.w = .5
	store(`cube.color.${key}`, h)
}

// ---------------------------------------------------------------- Cube image

// An image filling the cube's silhouette, drawn flat (in screen space, not per face), scaled to
// cover the cube's bounding box
let image = null // { tex, w, h, name }

// The image is kept in Cache Storage, as one response holding the file, its name in a header. Cache
// Storage needs a secure context (https, or localhost); elsewhere the image lasts until the page closes
const IMAGE_CACHE = "cube-editor", IMAGE_URL = new URL("cube-image", location.href).href
const imageCache = () => globalThis.caches ? caches.open(IMAGE_CACHE) : Promise.reject(new Error("No Cache Storage"))

async function setImage(blob, name, keep = true){
	const bitmap = await createImageBitmap(blob, Gamma.bitmapOpts)
	image?.tex.delete?.()
	image = { tex: Texture.from(bitmap, SMOOTH | ANISOTROPY), w: bitmap.width, h: bitmap.height, name }
	if(keep) await imageCache().then(c => c.put(IMAGE_URL, new Response(blob, { headers: {
		"Content-Type": blob.type || "application/octet-stream",
		"X-Image-Name": encodeURIComponent(name ?? ""),
	} }))).catch(e => console.warn("Couldn't keep the image", e))
}
function clearImage(){
	image?.tex.delete?.()
	image = null
	imageCache().then(c => c.delete(IMAGE_URL)).catch(() => {})
}

const filePicker = document.createElement("input")
filePicker.type = "file"
filePicker.accept = "image/*"
filePicker.onchange = () => {
	const file = filePicker.files[0]
	filePicker.value = ""
	if(file) setImage(file, file.name).catch(e => console.error("Couldn't load image", e))
}
// Dropping an image anywhere on the page works too
addEventListener("dragover", e => e.preventDefault())
addEventListener("drop", e => {
	e.preventDefault()
	const file = [...e.dataTransfer?.files ?? []].find(f => f.type.startsWith("image/"))
	if(file) setImage(file, file.name).catch(err => console.error("Couldn't load image", err))
})
try {
	// An image from before, kept in localStorage as a data URL, moves to the cache once
	const old = JSON.parse(localStorage.getItem("cube-editor-image"))
	if(old){
		await setImage(await fetch(old.url).then(r => r.blob()), old.name)
		localStorage.removeItem("cube-editor-image")
	}else{
		const res = await (await imageCache()).match(IMAGE_URL)
		if(res) await setImage(await res.blob(), decodeURIComponent(res.headers.get("X-Image-Name") ?? ""), false)
	}
} catch {}

// Draws the image over `b` (the cube's bounds) wherever the stencil is set
function drawImage(c, b){
	const {w, h} = image, k = max(b.w / w, b.h / h) // cover
	const ic = c.sub()
	ic.shader = null
	ic.mask = RGBA | IF_SET
	ic.drawRect(b.cx - w * k / 2, b.cy - h * k / 2, w * k, h * k, image.tex)
}

// ---------------------------------------------------------------- View

// Orthographic, turned to the isometric angle: 45° about Y, then tilted until the cube's three axes
// look equal. Dragging the background turns it within the range where the same three faces show
const ISO_YAW = PI / 4, ISO_PITCH = -atan(1 / SQRT2)
let yaw = ISO_YAW, pitch = ISO_PITCH

// Angles that turning the cube snaps to: every 15°, and the isometric pitch (its yaw is already one)
const DEG = PI / 180, SNAP_DIST = 2.5 * DEG
const YAW_SNAPS = [15, 30, 45, 60, 75].map(a => a * DEG)
const PITCH_SNAPS = [ISO_PITCH, ...YAW_SNAPS.map(a => -a)]
function snapAngle(a, snaps){
	if(!snap) return a
	const near = snaps.reduce((p, q) => abs(q - a) < abs(p - a) ? q : p)
	return abs(near - a) <= SNAP_DIST ? near : a
}

function applyView(v){
	v.rotateZY(pitch)
	v.rotateXZ(yaw)
}

// The light comes from the upper left, toward the viewer (view space: Y up, Z into the screen)
const TEXT_SHADING = .25 // how much of a face's shading its text takes
const LIGHT = (([x, y, z]) => { const l = hypot(x, y, z); return [x / l, y / l, z / l] })([-.5, .8, -.6])

// How dark a face with world normal n is, as a premultiplied black overlay written into `out`.
// The normal is turned as applyView() turns the cube: yaw about Y (Z towards X), then pitch about X
// (Y towards Z)
function writeShade(out, [x, y, z]){
	const cy = cos(yaw), sy = sin(yaw), cp = cos(pitch), sp = sin(pitch)
	const x1 = x * cy + z * sy, z1 = z * cy - x * sy
	const y2 = y * cp - z1 * sp, z2 = z1 * cp + y * sp
	const lit = max(0, x1 * LIGHT[0] + y2 * LIGHT[1] + z2 * LIGHT[2])
	out.x = out.y = out.z = 0
	out.w = shading * .75 * (1 - lit)
	return out
}

// Bounding box of the turned unit cube, in the units it is drawn in
function viewBounds(){
	const t = ctx.sub()
	t.reset(1, 0, 0, 1, 0, 0)
	const v = t.sub3d()
	applyView(v)
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
	for(let i = 0; i < 8; i++){
		const {x, y} = v.point((i & 1) - .5, (i >> 1 & 1) - .5, (i >> 2 & 1) - .5)
		x0 = min(x0, x); x1 = max(x1, x); y0 = min(y0, y); y1 = max(y1, y)
	}
	return { w: x1 - x0, h: y1 - y0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 }
}

// ---------------------------------------------------------------- Faces

// Faces are unit squares: origin `o`, text running along `u`, letters standing along `v`, on the
// cube from (-.5, -.5, -.5) to (.5, .5, .5). Y is up and Z goes into the screen. The top face
// continues the left face, folded back over their shared edge
const MARGIN = .035 // between the text and the face's edges, in face widths
const GAP = .05     // between lines
const SEAM = .002   // faces overlap a little, so no background shows along their shared edges

const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const faces = [
	{ o: [-.5, .5, -.5], u: [1, 0, 0], v: [0, 0, 1] },  // top
	{ o: [-.5, -.5, -.5], u: [1, 0, 0], v: [0, 1, 0] }, // left
	{ o: [.5, -.5, -.5], u: [0, 0, 1], v: [0, 1, 0] },  // right
]

// How to draw one line so its glyphs exactly fill the face's width and a line's height `L`:
// a scale for the height, a stretch for the width, a y-offset to sit the lowest glyph on the line's
// bottom, and the left side bearing to pull the first glyph to the edge. Spaces count at either end,
// so the caret has somewhere to go while typing
function layoutLine(str, L){
	let gb = Infinity, gt = -Infinity
	for(const ch of str){
		const g = glyph(ch.codePointAt(0))
		if(g.tex) gb = min(gb, g.y + PAD), gt = max(gt, g.y + g.h - PAD)
	}
	const blank = gb >= gt
	if(blank) gb = 0, gt = CAP
	const extraH = MIN_H - (gt - gb)
	if(extraH > 0){
		// Add the space where the glyphs leave it between the baseline and cap height: above a ".",
		// below a quote, on both sides of a "-"
		gb -= extraH * clamp(gb / (CAP - (gt - gb)), 0, 1)
		gt = gb + MIN_H
	}
	const first = str ? glyph(str.codePointAt(0)) : null
	const last = str ? glyph([...str].at(-1).codePointAt(0)) : null
	const total = font.measure(str)
	let left = first?.tex ? first.x + PAD : 0
	let right = last?.tex ? total - last.width + last.x + last.w - PAD : total
	const extraW = MIN_W - (right - left)
	if(!blank && extraW > 0) left -= extraW / 2, right += extraW / 2
	const s = max(L - GAP, 1e-3) / (gt - gb)
	const st = right - left > 1e-6 ? (1 - 2 * MARGIN) / ((right - left) * s) : 1
	return { str, start: 0, s, st, left, yOffset: GAP / 2 / s - gb }
}

// The face's TextField transformer: one RichText for the whole value, each line with its own scale
// and stretch. Lines only break at "\n", so they match the TextField's own lines
function faceText(face, value, field){
	const strs = value.split("\n")
	const L = face.L = (1 - 2 * MARGIN + GAP) / strs.length
	field.lineHeight = L
	field.lineAscend = (L + 1) / 2 // puts each line's baseline on the bottom of its slot
	const r = RichText(font)
	r.setTextPass(0, [face.textColor]) // the text colour with this face's shading, set as it's drawn
	let start = 0
	face.lines = strs.map((str, i) => {
		const m = layoutLine(str, L)
		m.start = start
		start += str.length + 1
		r.scale = m.s; r.stretch = m.st; r.yOffset = m.yOffset
		// Pull the first glyph's outline to the margin
		r.advance(MARGIN / (m.s * m.st) - m.left)
		r.add(str)
		if(i < strs.length - 1) r.add("\n")
		return m
	})
	store(`cube.face.${faces.indexOf(face)}`, value)
	return r
}

// Where the caret goes before character `j` of a line, in face units
const caretX = (m, j) => MARGIN + (font.measure(m.str.slice(0, j)) - m.left) * m.s * m.st

for(const [i, face] of faces.entries()){
	face.n = cross(face.u, face.v)
	face.out = face.n.map(a => -a) // u × v points into the cube for all three faces
	face.shade = vec4()
	face.textColor = vec4(1)
	const field = face.field = GUI.TextField.multiline((value, f) => faceText(face, value, f))
	// The caret and selection are drawn here, in face units, rather than inside the stretched text
	field.drawCursor = null
	field.selector = null
	// Plain Tab goes to the next face, rather than inserting a tab
	field.shiftTab = true
	field.tabCb = () => { faces[(i + 1) % faces.length].field.focus = true }
	field.value = load(`cube.face.${i}`) ?? DEFAULTS.texts[i]
	// Clicks in the margins focus the field too
	face.target = GUI.Target(() => {
		field.focus = true
		field.select(field.value.length)
	}, PointerState.TEXT, PointerState.TEXT)
}

function blurFields(){
	for(const f of allFields) f.focus = false
}

function drawSelection(c, face){
	const {field, lines, L} = face
	const s = field.selStart, e = field.selEnd
	if(s == e) return
	lines.forEach((m, k) => {
		const end = m.start + m.str.length
		if(e <= m.start || s > end || (s == end && e == end)) return
		const a = max(s, m.start) - m.start, b = min(e, end) - m.start
		const x0 = caretX(m, a), x1 = caretX(m, b) + (e > end ? .03 : 0)
		const y = (lines.length - 1 - k) * L + GAP / 2
		c.drawRect(x0, y, x1 - x0, L - GAP, selColor)
	})
}

function drawCaret(c, face){
	const {field, lines, L} = face
	if(field.selStart != field.selEnd || GUI.TextField.cursorTimer() % 1 >= .5) return
	const i = field.sel1
	let k = lines.length - 1
	while(k > 0 && lines[k].start > i) k--
	const m = lines[k]
	const y = (lines.length - 1 - k) * L + GAP / 2
	c.drawRect(caretX(m, i - m.start) - .006, y, .012, L - GAP, colors.text)
}

// Draws the cube centred on the context's origin, one unit to an edge. `live` adds the caret,
// selection and click targets; exports leave them out
function drawCube(c, input, live){
	const v = c.sub3d()
	applyView(v)
	const planes = faces.map(({o, u, v: w, n}) => {
		const f3 = v.sub()
		f3.transform(u[0], u[1], u[2], w[0], w[1], w[2], n[0], n[1], n[2], o[0], o[1], o[2])
		const f = f3.sub2dXY()
		f.shader = null
		return f
	})
	// The fills, marking the cube's silhouette in the stencil for the image and shading
	for(const f of planes){
		f.mask = RGBA | SET
		f.drawRect(-SEAM, -SEAM, 1 + 2 * SEAM, 1 + 2 * SEAM, colors.cube)
		f.mask = RGBA
	}
	if(image) drawImage(c, viewBounds())
	// Shading: the full amount over the colour or image, under the text. Each face unsets the stencil
	// as it goes, so where faces overlap along a seam only the first one darkens it. Drawn even when
	// it's 0, to leave the stencil clear
	for(const [k, face] of faces.entries()){
		const f = planes[k]
		f.mask = RGBA | IF_SET | UNSET
		f.drawRect(-SEAM, -SEAM, 1 + 2 * SEAM, 1 + 2 * SEAM, writeShade(face.shade, face.out))
		f.mask = RGBA
	}
	for(const [k, face] of faces.entries()){
		const f = planes[k]
		// The text is shaded through its own colour, by much less
		const lit = 1 - face.shade.w * TEXT_SHADING, tc = face.textColor
		tc.x = colors.text.x * lit; tc.y = colors.text.y * lit; tc.z = colors.text.z * lit; tc.w = 1
		if(!face.lines) continue
		// The field's box: inset by the margin less half a gap, since each line keeps half a gap
		const fc = f.sub()
		fc.translate(0, MARGIN - GAP / 2)
		const focused = live && face.field.focus
		if(focused) drawSelection(fc, face)
		if(live) face.target.draw(f.sub(), input, 1, 1)
		face.field.draw(fc.sub(), input, 1, 1 - 2 * MARGIN + GAP)
		if(focused) drawCaret(fc, face)
	}
}

// ---------------------------------------------------------------- Panel

const ui = {
	panel: vec4(.1, .1, .11, 1),
	field: vec4(.17, .17, .19, 1),
	fieldFocus: vec4(.24, .24, .27, 1),
	border: vec4(.3, .3, .33, 1),
	text: vec4(.93, .93, .95, 1),
	dim: vec4(.55, .55, .6, 1),
	button: [vec4(.2, .2, .23, 1), vec4(.27, .27, .31, 1), vec4(.15, .15, .17, 1)],
}

// Layout, in GUI units (16 CSS pixels)
const PANEL_PAD = 1.2, ROW_H = 2, ROW_GAP = .6, LABEL_W = 7.5
const SW = 1.5, SW_PITCH = 2.05, HEX_W = 7, BTN_H = 2.2, BTN_GAP = .8
const PANEL_W = PANEL_PAD * 2 + LABEL_W + SW_PITCH * PALETTE.length + .4 + HEX_W
const TRACK_W = SW_PITCH * (PALETTE.length - 1) + SW // the swatches' width
const ROWS = 5 // three colours, shading, image
const PANEL_H = PANEL_PAD * 2 + ROW_H * ROWS + ROW_GAP * ROWS + BTN_H
const rowY = i => PANEL_H - PANEL_PAD - (i + 1) * ROW_H - i * ROW_GAP

// Text in a box of height h starting at (x, y), its capitals centred vertically. `align` 0 is left,
// .5 centred
function label(c, str, x, y, h, size, color, align = 0){
	const t = c.sub()
	t.translate(x - align * font.measure(str) * size, y + (h - CAP * size) / 2)
	t.scale(size)
	t.shader = Shader.MSDF
	font.draw(t, str, [color])
}

const rows = [["cube", "Cube"], ["text", "Text"], ["bg", "Background"]].map(([key, name]) => {
	const field = GUI.TextField(font, "#RRGGBB", ui.text)
	const simple = field.transformer
	// Apply the colour as soon as the field holds a valid one
	field.transformer = (value, f) => {
		const h = parseHex(value)
		if(h && h != hex[key]) setColor(key, h)
		return simple(value, f)
	}
	field.lineAscend = field.lineHeight - 1 + CAP // centres the capitals in a box lineHeight tall
	field.shiftEnter = true // so plain Enter calls enterCb
	field.enterCb = blurFields
	field.value = hex[key]
	const swatches = PALETTE.map(h => ({ hex: h, color: writeHex(vec4(), h), target: GUI.Target(() => {
		setColor(key, h)
		field.value = h
	}) }))
	return { key, name, field, swatches }
})

const button = (text, w, cb) => ({ text, w, target: GUI.Target(cb) })
function drawButton(p, b, x, y, h = BTN_H){
	p.drawRect(x, y, b.w, h, ui.button[b.target.state])
	label(p, b.text, x + b.w / 2, y, h, .8, ui.text, .5)
	const t = p.sub()
	t.translate(x, y)
	b.target.draw(t, ictx, b.w, h)
}

// Export starts outside the frame (see renderPNG())
const startExport = transparent => setTimeout(() => savePNG(transparent).catch(e => console.error("Export failed", e)))

// The clipboard is written from the click itself, with a promise for the image: browsers only allow
// it in response to a user action. It needs a secure context (https, or localhost)
let copyTimer = 0
async function copyImage(){
	let text = "Copied!"
	try {
		const png = new Promise((res, rej) => setTimeout(() => renderPNG(false).then(res, rej)))
		png.catch(() => {}) // reported through write(), if that gets as far as using it
		await navigator.clipboard.write([new ClipboardItem({ "image/png": png })])
	} catch(e) {
		console.error("Couldn't copy the image", e)
		text = "Copy failed"
	}
	copyButton.text = text
	clearTimeout(copyTimer)
	copyTimer = setTimeout(() => { copyButton.text = "Copy image" }, 1500)
}
const copyButton = button("Copy image", 8, copyImage)

const snapText = () => `Snap: ${snap ? "on" : "off"}`
const snapButton = button(snapText(), 6.5, () => {
	snap = !snap
	snapButton.text = snapText()
	store("cube.snap", snap ? "1" : "0")
})
const buttons = [
	button("Save PNG", 7.5, () => startExport(false)),
	button("Save transparent PNG", 11, () => startExport(true)),
	copyButton,
	snapButton,
]
const imageButtons = [
	// Opening the picker from the click keeps the browser's user-activation requirement satisfied
	button("Choose image…", 9.5, () => filePicker.click()),
	button("Remove", 6, clearImage),
]

// Shading slider: pressing or dragging along the track sets it
const shadingTarget = GUI.Target(null, PointerState.POINTER, PointerState.GRABBING)
shadingTarget.onStateChange((state, _prev, x) => {
	if(state != GUI.Target.CLICK || x != x) return
	shading = clamp(x / TRACK_W, 0, 1)
	store("cube.shading", shading)
})

function drawPanel(w, ps){
	const H = PANEL_H * ps
	ctx.shader = null
	ctx.drawRect(0, 0, w, H, ui.panel)
	// The panel's empty space takes pointers, so they don't turn the cube or blur a face
	ictx.onPointerUpdate((id, ptr) => {
		if(ptr && ctx.unproject(ptr).y < H){
			ptr.setHint?.(PointerState.DEFAULT)
			return null
		}
	})
	const p = ctx.sub()
	p.translate((w - PANEL_W * ps) / 2, 0)
	p.scale(ps)
	p.shader = null

	rows.forEach((row, i) => {
		const y = rowY(i)
		label(p, row.name, PANEL_PAD, y, ROW_H, .85, ui.text)
		row.swatches.forEach((sw, j) => {
			const x = PANEL_PAD + LABEL_W + j * SW_PITCH, sy = y + (ROW_H - SW) / 2
			if(hex[row.key] == sw.hex){
				p.drawRect(x - .25, sy - .25, SW + .5, SW + .5, ui.text)
				p.drawRect(x - .14, sy - .14, SW + .28, SW + .28, ui.panel)
			}
			const grow = sw.target.state ? .08 : 0
			p.drawRect(x - grow - .06, sy - grow - .06, SW + 2 * grow + .12, SW + 2 * grow + .12, ui.border)
			p.drawRect(x - grow, sy - grow, SW + 2 * grow, SW + 2 * grow, sw.color)
			const t = p.sub()
			t.translate(x, sy)
			sw.target.draw(t, ictx, SW, SW)
		})
		// Hex field, with a chip of the current colour
		const fx = PANEL_W - PANEL_PAD - HEX_W
		p.drawRect(fx, y, HEX_W, ROW_H, row.field.focus ? ui.fieldFocus : ui.field)
		p.drawRect(fx + .45, y + .45, ROW_H - .9, ROW_H - .9, ui.border)
		p.drawRect(fx + .5, y + .5, ROW_H - 1, ROW_H - 1, colors[row.key])
		const fs = .8, t = p.sub()
		t.translate(fx + ROW_H, y)
		t.scale(fs)
		row.field.draw(t, ictx, (HEX_W - ROW_H - .3) / fs, ROW_H / fs)
	})

	const x0 = PANEL_PAD + LABEL_W, valueX = PANEL_W - PANEL_PAD - HEX_W

	// Shading: a track filled up to the value, with a handle
	let y = rowY(3)
	label(p, "Shading", PANEL_PAD, y, ROW_H, .85, ui.text)
	const ty = y + ROW_H / 2 - .2
	p.drawRect(x0, ty, TRACK_W, .4, ui.field)
	p.drawRect(x0, ty, TRACK_W * shading, .4, ui.dim)
	const hx = x0 + TRACK_W * shading, hs = shadingTarget.state ? .6 : .5
	p.drawRect(hx - hs, y + ROW_H / 2 - hs, hs * 2, hs * 2, ui.text)
	label(p, `${round(shading * 100)}%`, valueX + .5, y, ROW_H, .8, ui.dim)
	const st = p.sub()
	st.translate(x0, y)
	shadingTarget.draw(st, ictx, TRACK_W, ROW_H)

	// Cube image: choose / remove, and the image's name
	y = rowY(4)
	label(p, "Cube image", PANEL_PAD, y, ROW_H, .85, ui.text)
	let x = x0
	for(const b of image ? imageButtons : imageButtons.slice(0, 1)){
		drawButton(p, b, x, y, ROW_H)
		x += b.w + .6
	}
	let name = image ? image.name || "image" : "None (or drop one here)"
	const maxName = PANEL_W - PANEL_PAD - x - .4
	while(name.length > 1 && font.measure(name) * .75 > maxName) name = name.slice(0, -2) + "…"
	label(p, name, x + .4, y, ROW_H, .75, ui.dim)

	const total = buttons.reduce((a, b) => a + b.w, 0) + BTN_GAP * (buttons.length - 1)
	x = (PANEL_W - total) / 2
	for(const b of buttons){
		drawButton(p, b, x, PANEL_PAD)
		x += b.w + BTN_GAP
	}
}

// ---------------------------------------------------------------- Pointer: blur and turn

const allFields = [...faces.map(f => f.field), ...rows.map(r => r.field)]
const down = new Set()
let drag = null, freshPress = false

// Called first for every pointer event: runs a drag in progress, and notes whether this event is a
// new press (a pointer held down from elsewhere shouldn't start a drag)
function capturePointer(id, ptr){
	if(drag?.id == id){
		if(ptr?.pressed){
			yaw = snapAngle(clamp(drag.yaw - (ptr.x - drag.x) * PI, .02, PI / 2 - .02), YAW_SNAPS)
			pitch = snapAngle(clamp(drag.pitch + (ptr.y - drag.y) * PI, .02 - PI / 2, -.02), PITCH_SNAPS)
			ptr.setHint?.(PointerState.GRABBING)
			return null
		}
		drag = null
	}
	freshPress = !!ptr?.pressed && !down.has(id)
	if(ptr?.pressed) down.add(id)
	else down.delete(id)
}

// Called last: whatever nothing else took. A press here blurs any field and starts turning the cube
function backgroundPointer(id, ptr){
	if(!ptr) return
	if(ptr.pressed && freshPress){
		blurFields()
		drag = { id, x: ptr.x, y: ptr.y, yaw, pitch }
		ptr.setHint?.(PointerState.GRABBING)
	}else if(!ptr.pressed) ptr.setHint?.(PointerState.GRAB)
}

// ---------------------------------------------------------------- Export

const exportInput = InputContext()

// The cube as a PNG blob
async function renderPNG(transparent){
	const b = viewBounds(), m = .04 * max(b.w, b.h)
	// Drawn at twice the size and scaled down, for smooth edges. A plain texture, since readData()
	// can't read a multisampled Texture.Surface. Up to 2048 pixels on the long side, less if the GPU
	// can't make a texture twice that
	const long = min(2048, floor(gl.getParameter(gl.MAX_TEXTURE_SIZE) / 2))
	const unitPx = long / (max(b.w, b.h) + 2 * m)
	const W = ceil((b.w + 2 * m) * unitPx), H = ceil((b.h + 2 * m) * unitPx)
	const W2 = W * 2, H2 = H * 2
	const tex = Texture(W2, H2, 1, 0, Formats.RGBA)
	// For the cube image. A Surface: WebGL can't make a stencil-only texture
	const stencil = Texture.Surface(W2, H2, 0, Formats.STENCIL)
	const d = Drawable()
	d.setTarget(0, tex)
	d.setTarget(-1, stencil)
	d.reset(1 / (b.w + 2 * m), 0, 0, 1 / (b.h + 2 * m), .5, .5)
	d.clear(transparent ? vec4(0) : colors.bg)
	d.translate(-b.cx, -b.cy)
	let px
	try {
		drawCube(d, exportInput, false)
		px = await tex.readData()
	} finally {
		tex.delete?.()
		stencil.delete?.()
	}
	// Rows come bottom first, and colours premultiplied
	const img = new ImageData(W2, H2), out = img.data, row = W2 * 4
	for(let y = 0; y < H2; y++) out.set(px.subarray((H2 - 1 - y) * row, (H2 - y) * row), y * row)
	if(transparent) for(let i = 0; i < out.length; i += 4){
		const a = out[i + 3]
		if(a && a < 255){ const k = 255 / a; out[i] *= k; out[i + 1] *= k; out[i + 2] *= k }
	}
	const big = new OffscreenCanvas(W2, H2)
	big.getContext("2d").putImageData(img, 0, 0)
	const cv = new OffscreenCanvas(W, H), c2 = cv.getContext("2d")
	c2.imageSmoothingQuality = "high"
	c2.drawImage(big, 0, 0, W, H)
	return cv.convertToBlob({ type: "image/png" })
}

async function savePNG(transparent){
	const name = faces.map(f => f.field.value.split("\n")[0]).join("-").replace(/[^\w-]+/g, "")
	download(await renderPNG(transparent), `cube-${name || "export"}${transparent ? "-transparent" : ""}.png`)
}

// ---------------------------------------------------------------- Loop

for(const key in colors) setColor(key, hex[key])

let cw = 0, ch = 0
function frame(){
	const W = round(innerWidth * devicePixelRatio), H = round(innerHeight * devicePixelRatio)
	if(W != cw || H != ch) setSize(cw = W, ch = H)

	const {width: w, height: h} = getGUIDimensions()
	ctx.reset(1 / w, 0, 0, 1 / h, 0, 0)
	ctx.clear(colors.bg)
	ictx.reset()
	ictx.onPointerUpdate(backgroundPointer)

	// Keep each hex field showing its colour once it's no longer being edited
	for(const r of rows) if(!r.field.focus && r.field.value != hex[r.key]) r.field.value = hex[r.key]

	const ps = min(1, (w - 1) / PANEL_W), panelH = PANEL_H * ps
	const hintH = 3
	const x0 = 1, x1 = w - 1, y0 = panelH + 1.5, y1 = h - hintH
	const b = viewBounds()
	const size = max(.01, min((x1 - x0) / b.w, (y1 - y0) / b.h))
	const c = ctx.sub()
	c.translate((x0 + x1) / 2, (y0 + y1) / 2)
	c.scale(size)
	c.translate(-b.cx, -b.cy)
	drawCube(c, ictx, true)

	const hint = "Click a face to type  ·  Enter for a new line  ·  Tab for the next face  ·  Drag around the cube to turn it"
	const hs = min(.8, (w - 2) / font.measure(hint))
	label(ctx, hint, w / 2, h - hintH, hintH, hs, hintColor, .5)

	drawPanel(w, ps)
	ictx.onPointerUpdate(capturePointer)
}
loop(frame)
