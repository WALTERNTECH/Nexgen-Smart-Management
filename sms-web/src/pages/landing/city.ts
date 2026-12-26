import {
  AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, Color, CylinderGeometry, DynamicDrawUsage, Group, InstancedBufferAttribute, InstancedMesh,
  Mesh, MeshBasicMaterial, Object3D, PerspectiveCamera, PlaneGeometry, Raycaster, Scene, ShaderMaterial, Sprite, SpriteMaterial, SRGBColorSpace, Vector2, Vector3, WebGLRenderer,
} from 'three'

/**
 * The estate behind the headline: a night city drawn live. Rent travels along
 * the streets and lights the unit it belongs to. It turns with a drag, answers a
 * tap on any building, and rearranges itself for each thing the app does.
 */
export type Mode = 'pay' | 'remind' | 'lease' | 'meter' | 'report'
export interface Hit { unit: string; amount: number }
interface Hooks { anchor(x: number, y: number): void; paid(h: Hit): void; tag(x: number, y: number, text: string | null): void }
export interface City { mode(m: Mode): void; run(on: boolean): void; dispose(): void }

const GOLD = new Color('#E3B62F'), INK = new Color('#0B0D10')
const PITCH = 4, REACH = 7
const COLS = 4, FLOORS = 9, SIDE = 1.6, STOREY = 0.98, BASE = 0.9
const TOP = BASE + FLOORS * STOREY
const rnd = (a: number, b = 0) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s) }
const ease = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3)
const near = (a: number, b: number, k: number, dt: number) => a + (b - a) * (1 - Math.exp(-k * dt))

const VEIL = /* glsl */`
uniform vec2 uSize; uniform vec4 uVeil; uniform vec3 uInk;
vec3 veil(vec3 c, float d) {
  c = mix(c, uInk, smoothstep(17., 34., d));
  float t = uVeil.w > .5 ? gl_FragCoord.x / uSize.x : 1. - gl_FragCoord.y / uSize.y;
  return mix(uInk, c, mix(uVeil.z, 1., smoothstep(uVeil.x, uVeil.y, t)));
}`

const HOUSE_V = /* glsl */`
attribute float aSeed; attribute float aHit; attribute float aBar;
varying vec3 vP, vN, vS, vW; varying float vSeed, vHit, vBar;
void main() {
  vS = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  vP = position * vS; vN = normal; vSeed = aSeed; vHit = aHit; vBar = aBar;
  vec4 w = instanceMatrix * vec4(position, 1.); vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`
const HOUSE_F = /* glsl */`
uniform float uTime, uMorph;
varying vec3 vP, vN, vS, vW; varying float vSeed, vHit, vBar;
${VEIL}
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  float age = uTime - vHit, near = length(vW.xz);
  float fresh = age < 5. ? exp(-age * .7) : 0.;
  vec3 c;
  if (vN.y > .5) {
    vec2 e = vS.xz * .5 - abs(vP.xz);
    c = mix(vec3(.105, .122, .145), vec3(.2, .225, .26), 1. - step(.09, min(e.x, e.y)));
    c += vec3(.5, .39, .09) * fresh * .55;
  } else {
    bool x = abs(vN.x) > .5;
    float w = x ? vS.z : vS.x, u = (x ? vP.z : vP.x) + w * .5;
    c = x ? vec3(.165, .188, .222) : vec3(.105, .121, .146);
    float cw = .5, ch = .52, m = mod(w - .24, cw) * .5 + .12;
    vec2 g = vec2((u - m) / cw, (vP.y - .42) / ch), id = floor(g), f = fract(g), px = fwidth(g);
    bool inside = u > m && u < w - m && vP.y > .42 && vP.y < vS.y - .2;
    vec2 a = smoothstep(vec2(.2, .2) - px, vec2(.2, .2) + px, f) * (1. - smoothstep(vec2(.8, .82) - px, vec2(.8, .82) + px, f));
    float win = inside ? a.x * a.y : 0.;
    float r = h2(id + vSeed * 57. + (x ? 13. : 0.));
    float level = .5 + .16 * sin(uTime * .16 + vSeed * 40.) + fresh * .5;
    float on = smoothstep(r - .03, r + .03, level);
    vec3 lit = mix(vec3(.62, .46, .11), vec3(.93, .76, .27), h2(id * 3.1 + vSeed));
    lit = mix(lit, vec3(1., .9, .64), step(.93, h2(id * 7.7 + vSeed)));
    vec3 glass = mix(vec3(.05, .06, .075), lit * (.78 + fresh * .5), on);
    c = mix(c, glass, win);
    c *= .72 + .28 * smoothstep(0., 2.2, vP.y);
    float band = age < 3. ? exp(-abs(vP.y - age * 4.5) * 3.2) : 0.;
    c += vec3(.89, .71, .18) * band * .85;
  }
  vec3 bar = vN.y > .5 ? vec3(1., .87, .47) : abs(vN.x) > .5 ? vec3(.89, .71, .18) : vec3(.62, .48, .1);
  c = mix(c, mix(c * .4, bar, vBar), uMorph);
  gl_FragColor = vec4(veil(c, near), 1.);
}`

const GROUND_V = /* glsl */`varying vec3 vW; void main() { vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`
const GROUND_F = /* glsl */`
uniform float uTime; varying vec3 vW;
${VEIL}
float h1(float n) { return fract(sin(n * 91.7) * 43758.5453); }
// Traffic: light on one lane, tail lights on the other
vec3 cars(float across, float along, float road) {
  vec3 c = vec3(0.);
  for (int i = 0; i < 2; i++) {
    float s = i == 0 ? 1. : -1., k = h1(road * 7.3 + float(i) * 3.1);
    float L = 15. + 9. * k, p = mod(along * s - uTime * (2.1 + 1.6 * k) + k * 40., L);
    float d = across - s * .21, beam = exp(-d * d * 130.);
    float tail = p > L - 2.4 ? 0. : exp(-p * 26.) ;
    float body = exp(-pow(p - .12, 2.) * 90.), glow = exp(-abs(d) * 9.) * exp(-pow(p - .3, 2.) * 3.5);
    vec3 hue = i == 0 ? vec3(1., .93, .74) : vec3(.93, .3, .16);
    c += hue * (beam * (body + tail) + glow * .2);
  }
  return c;
}
void main() {
  vec2 q = mod(vW.xz + 2., 4.) - 2., st = 2. - abs(q), road = floor((vW.xz + 4.) / 4.);
  vec2 off = vW.xz - (floor(vW.xz / 4.) * 4. + 2.);
  float px = fwidth(vW.x) + .004;
  float isRoad = 1. - smoothstep(.44 - px, .44 + px, min(st.x, st.y));
  vec3 c = mix(vec3(.088, .102, .122), vec3(.052, .061, .073), isRoad);
  float kerb = smoothstep(.05, .0, abs(min(st.x, st.y) - .46)); c += vec3(.09, .1, .115) * kerb;
  bool cross = max(st.x, st.y) < .5;
  if (!cross && st.x < .44) { c += vec3(.12) * step(abs(off.x), .012 + px * .3) * step(.5, fract(vW.z * 1.4)); }
  if (!cross && st.y < .44) { c += vec3(.12) * step(abs(off.y), .012 + px * .3) * step(.5, fract(vW.x * 1.4)); }
  if (st.x < .44) c += cars(off.x, vW.z, road.x + 3.);
  if (st.y < .44) c += cars(off.y, vW.x, road.y + 57.);
  float lamp = exp(-dot(off, off) * 1.5); c += vec3(.46, .35, .12) * lamp * .5;
  gl_FragColor = vec4(veil(c, length(vW.xz)), 1.);
}`

/** A box whose faces carry their own shade: the light comes from the right. */
function block(w: number, h: number, d: number, x: number, y: number, z: number, top: string, right: string, left: string) {
  const g = new BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y + h / 2, z)
  const n = g.getAttribute('normal'), c = new Float32Array(n.count * 3), a = new Color(top), b = new Color(right), l = new Color(left)
  for (let i = 0; i < n.count; i++) (n.getY(i) > 0.5 ? a : Math.abs(n.getX(i)) > 0.5 ? b : l).toArray(c, i * 3)
  g.setAttribute('color', new BufferAttribute(c, 3))
  return g
}
function merge(list: BufferGeometry[]) {
  const out = new BufferGeometry()
  for (const k of ['position', 'color']) {
    const parts = list.map((g) => g.getAttribute(k).array as Float32Array), all = new Float32Array(parts.reduce((s, p) => s + p.length, 0))
    let o = 0; for (const p of parts) { all.set(p, o); o += p.length }
    out.setAttribute(k, new BufferAttribute(all, 3))
  }
  list.forEach((g) => g.dispose())
  return out
}

/** Which unit a window is, by its side, column and floor */
const unitName = (i: number) => `${i < COLS * FLOORS ? 'A' : 'B'}${(i % (COLS * FLOORS)) + 1}`
const DUE = [21, 6, 50, 26, 13, 58, 33, 17, 45, 29, 2, 63]
const RENTS = [45000, 32000, 65000, 28000, 52000]
const VACANT = 22

export function createCity(canvas: HTMLCanvasElement, hooks: Hooks): City {
  const wide = () => canvas.clientWidth >= 1024
  const gl = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' })
  gl.setClearColor(INK); gl.outputColorSpace = SRGBColorSpace
  const scene = new Scene(), cam = new PerspectiveCamera(30, 1, 1, 90)
  const shared = { uTime: { value: 0 }, uMorph: { value: 0 }, uSize: { value: new Vector2(1, 1) }, uVeil: { value: [0, 0, 0, 1] as number[] }, uInk: { value: new Vector3(11 / 255, 13 / 255, 16 / 255) } }
  const trash: Array<{ dispose(): void }> = []
  const keep = <T extends { dispose(): void }>(x: T) => { trash.push(x); return x }

  const ground = new Mesh(keep(new PlaneGeometry(90, 90)), keep(new ShaderMaterial({ uniforms: shared, vertexShader: GROUND_V, fragmentShader: GROUND_F })))
  ground.rotation.x = -Math.PI / 2; scene.add(ground)

  // The neighbourhood
  type Lot = { x: number; z: number; w: number; d: number; h: number; bar: number; far: number }
  const lots: Lot[] = []
  const BARS = [0.84, 0.76, 0.62, 0.66, 0.53] // November back to July, walking away from the tower
  for (let i = -REACH; i <= REACH; i++) for (let j = -REACH; j <= REACH; j++) {
    if (!i && !j) continue
    const r = rnd(i + 20, j + 40), front = i + j, far = Math.hypot(i, j)
    const open = i >= 0 && j >= 0 && front < 5
    const h = open ? 0.34 + r * 0.4 + (front > 2 ? 0.5 : 0) : front > 0 ? 1 + r * 1.6 : 2 + r * 4.6 + (r > 0.82 ? 2.2 : 0)
    lots.push({ x: i * PITCH, z: j * PITCH, w: 1.9 + rnd(i, j + 9) * 0.75, d: 1.9 + rnd(i + 5, j) * 0.75, h, bar: j === 0 && i > 0 && i <= 5 ? BARS[i - 1] * TOP : 0, far })
  }
  const unitBox = keep(new BoxGeometry(1, 1, 1)); unitBox.translate(0, 0.5, 0)
  const houses = new InstancedMesh(unitBox, keep(new ShaderMaterial({ uniforms: shared, vertexShader: HOUSE_V, fragmentShader: HOUSE_F })), lots.length)
  const hits = new Float32Array(lots.length).fill(-99)
  const hitAttr = new InstancedBufferAttribute(hits, 1); hitAttr.setUsage(DynamicDrawUsage)
  unitBox.setAttribute('aSeed', new InstancedBufferAttribute(new Float32Array(lots.map((_, i) => rnd(i, 3))), 1))
  unitBox.setAttribute('aBar', new InstancedBufferAttribute(new Float32Array(lots.map((l) => (l.bar ? 1 : 0))), 1))
  unitBox.setAttribute('aHit', hitAttr)
  houses.frustumCulled = false; scene.add(houses)
  // Water tanks on the roofs
  const tankShape = keep(new CylinderGeometry(0.24, 0.24, 0.42, 10)); tankShape.translate(0, 0.21, 0)
  const tanked = lots.map((_, i) => i).filter((i) => rnd(i, 71) > 0.45 && lots[i].far < 6)
  const tanks = new InstancedMesh(tankShape, keep(new MeshBasicMaterial({ color: '#05070a' })), tanked.length)
  tanks.frustumCulled = false; scene.add(tanks)

  // The tower
  const tower = new Group(); scene.add(tower)
  const vc = keep(new MeshBasicMaterial({ vertexColors: true }))
  const L = ['#7d8794', '#4c5562', '#2f3742'] as const, S = ['#a3acb7', '#79838f', '#59626d'] as const, D = ['#2a313a', '#161b21', '#10141a'] as const
  const parts = [block(4, 0.12, 4, 0, 0, 0, '#2a313a', '#3b434e', '#262d36'), block(3.2, TOP, 3.2, 0, 0.1, 0, ...L)]
  for (let f = 0; f <= FLOORS; f++) parts.push(block(3.42, 0.1, 3.42, 0, BASE + f * STOREY - 0.06, 0, ...S))
  parts.push(block(3.42, 0.34, 3.42, 0, TOP + 0.02, 0, ...S), block(3.1, 0.02, 3.1, 0, TOP + 0.36, 0, '#1b2128', '#1b2128', '#1b2128'))
  parts.push(block(1.1, 0.7, 0.9, -0.7, TOP + 0.36, -0.8, ...L), block(0.5, 0.62, 0.5, 0.55, TOP + 0.36, -0.95, ...D), block(0.5, 0.62, 0.5, 1.15, TOP + 0.36, -0.95, ...D))
  parts.push(block(1.1, 0.66, 0.1, 0, 0.12, 1.62, '#ffd978', '#ffd978', '#f0c457'), block(1.6, 0.09, 0.6, 0, 0.8, 1.8, ...S))
  const body = new Mesh(keep(merge(parts)), vc); tower.add(body)
  const panes = COLS * FLOORS * 2
  const glass = new InstancedMesh(keep(new BoxGeometry(1, 1, 1)), keep(new MeshBasicMaterial()), panes)
  const o = new Object3D(), spots: Vector3[] = []
  for (let i = 0; i < panes; i++) {
    const k = i % (COLS * FLOORS), left = i < COLS * FLOORS, c = k % COLS, f = Math.floor(k / COLS)
    const u = (c - (COLS - 1) / 2) * 0.76, y = BASE + f * STOREY + 0.47
    if (left) { o.position.set(u, y, SIDE); o.scale.set(0.56, 0.62, 0.06) } else { o.position.set(SIDE, y, -u); o.scale.set(0.06, 0.62, 0.56) }
    o.updateMatrix(); glass.setMatrixAt(i, o.matrix); spots.push(o.position.clone())
  }
  tower.add(glass)
  const sheet = document.createElement('canvas'); sheet.width = 1024; sheet.height = 128
  const sign = keep(new CanvasTexture(sheet)); sign.colorSpace = SRGBColorSpace
  const paint = () => { const x = sheet.getContext('2d')!; x.clearRect(0, 0, 1024, 128); x.font = '800 104px "Archivo Variable", Archivo, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#FFD35A'; x.fillText('AMANI TOWERS', 512, 68, 1000); sign.needsUpdate = true }
  paint(); void document.fonts?.load('800 104px "Archivo Variable"').then(paint).catch(() => {})
  const board = new Mesh(keep(new PlaneGeometry(3.3, 0.42)), keep(new MeshBasicMaterial({ map: sign, transparent: true }))); board.position.set(0, TOP + 0.66, 1.72); tower.add(board)
  const board2 = board.clone(); board2.position.set(1.72, TOP + 0.66, 0); board2.rotation.y = Math.PI / 2; tower.add(board2)

  // Light
  const dot = document.createElement('canvas'); dot.width = dot.height = 128
  { const x = dot.getContext('2d')!, g = x.createRadialGradient(64, 64, 0, 64, 64, 64); g.addColorStop(0, 'rgba(255,214,110,.95)'); g.addColorStop(0.25, 'rgba(240,184,60,.42)'); g.addColorStop(1, 'rgba(227,182,47,0)'); x.fillStyle = g; x.fillRect(0, 0, 128, 128) }
  const halo = keep(new CanvasTexture(dot))
  const glow = new Sprite(keep(new SpriteMaterial({ map: halo, blending: AdditiveBlending, depthWrite: false, depthTest: false, transparent: true, opacity: 0 }))); scene.add(glow)

  // Rent on its way
  const RUNS = 9, TAIL = 26
  const trail = new InstancedMesh(keep(new BoxGeometry(1, 1, 1)), keep(new MeshBasicMaterial({ color: GOLD })), RUNS * TAIL); trail.frustumCulled = false; scene.add(trail)
  type Run = { path: Vector3[]; long: number[]; total: number; s: number; v: number; done: boolean; end(): void }
  const runs: Array<Run | null> = Array(RUNS).fill(null)
  const send = (path: Vector3[], v: number, end: () => void) => {
    const slot = runs.findIndex((r) => !r); if (slot < 0) return false
    const long = path.slice(1).map((p, i) => p.distanceTo(path[i]))
    runs[slot] = { path, long, total: long.reduce((a, b) => a + b, 0), s: 0, v, done: false, end }
    return true
  }
  const at = new Vector3()
  const along = (r: Run, s: number) => { let i = 0; s = Math.max(0, s); while (i < r.long.length - 1 && s > r.long[i]) s -= r.long[i++]; return at.lerpVectors(r.path[i], r.path[i + 1], Math.min(1, s / r.long[i])) }

  // Rings that climb the tower as the meters are read
  const frame = keep(merge([block(4, 0.09, 0.09, 0, 0, 2, '#fff', '#fff', '#fff'), block(4, 0.09, 0.09, 0, 0, -2, '#fff', '#fff', '#fff'), block(0.09, 0.09, 4, 2, 0, 0, '#fff', '#fff', '#fff'), block(0.09, 0.09, 4, -2, 0, 0, '#fff', '#fff', '#fff')]))
  const rings = [0, 1, 2].map((i) => { const m = new Mesh(frame, keep(new MeshBasicMaterial({ color: i === 1 ? '#ffffff' : GOLD, transparent: true, opacity: 0 }))); tower.add(m); return m })
  // Texts leaving for the tenants who owe
  const NOTES = 14
  const notes = new InstancedMesh(keep(new BoxGeometry(0.5, 0.32, 0.05)), keep(new MeshBasicMaterial({ color: '#ffffff' })), NOTES); notes.frustumCulled = false; scene.add(notes)

  // State
  let mode: Mode = 'pay', time = 0, grow = 0, morph = 0, notesOn = 0, ringsOn = 0, on = false, id = 0, last = 0, turn = 0, spin = 0, px = 0, py = 0, sx = 0, sy = 0
  let next = 0, target = DUE[0], shown = 11, wait = 1.6, hot = -1, hotAt = -99, ambient = 0.8, hover = -1, tagAt: Vector3 | null = null, tagEnd = 0
  const lit = new Set(Array.from({ length: panes }, (_, i) => i).filter((i) => !DUE.includes(i) && i !== VACANT))
  const c = new Color(), white = new Color('#ffffff'), dark = new Color('#0f1317'), flash = new Color('#FFE08A')
  const shades = Array.from({ length: panes }, (_, i) => new Color().lerpColors(new Color('#A97F16'), new Color('#F0C54A'), rnd(i, 11)))

  const toWindow = (i: number, v: number, end: () => void) => {
    const p = spots[i], left = i < COLS * FLOORS, from = rnd(i, time) > 0.5 ? 24 : -24
    const y = 0.16
    send(left ? [new Vector3(from, y, 2), new Vector3(p.x, y, 2), new Vector3(p.x, y, 1.84), new Vector3(p.x, p.y, 1.84)] : [new Vector3(2, y, from), new Vector3(2, y, p.z), new Vector3(1.84, y, p.z), new Vector3(1.84, p.y, p.z)], v, end)
  }
  const toHouse = (i: number, v: number, end?: () => void) => {
    const l = lots[i], y = 0.16, z = l.z + 2, face = l.z + l.d / 2 + 0.05, from = l.x > 0 ? l.x + 16 : l.x - 16
    return send([new Vector3(from, y, z), new Vector3(l.x, y, z), new Vector3(l.x, y, face), new Vector3(l.x, l.h, face)], v, () => { hits[i] = time; hitAttr.needsUpdate = true; end?.() })
  }
  const land = (i: number) => { lit.add(i); hot = i; hotAt = time }

  const ray = new Raycaster(), ptr = new Vector2()
  const aim = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); ray.setFromCamera(ptr, cam) }
  const pick = () => {
    const w = ray.intersectObject(glass)[0], b = ray.intersectObject(body)[0], h = ray.intersectObject(houses)[0]
    if (w?.instanceId !== undefined && (!h || w.distance < h.distance)) return { pane: w.instanceId }
    if (b && (!h || b.distance < h.distance)) return { tower: true }
    return h?.instanceId !== undefined && lots[h.instanceId].far < 6.5 ? { house: h.instanceId } : null
  }
  const place = (v: Vector3) => { const q = at.copy(v).project(cam); return [(q.x * 0.5 + 0.5) * canvas.clientWidth, (-q.y * 0.5 + 0.5) * canvas.clientHeight] as const }
  let held: { x: number; y: number; turn: number; moved: boolean } | null = null
  const down = (e: PointerEvent) => { held = { x: e.clientX, y: e.clientY, turn, moved: false }; spin = 0 }
  const move = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect()
    if (e.pointerType === 'mouse') { px = (e.clientX - r.left) / r.width - 0.5; py = (e.clientY - r.top) / r.height - 0.5 }
    if (held) { const dx = e.clientX - held.x; if (Math.abs(dx) > 5) held.moved = true; if (held.moved) turn = Math.max(-0.75, Math.min(0.75, held.turn - dx * 0.0042)); return }
    if (e.pointerType !== 'mouse' || e.target !== canvas) { hover = -1; return }
    aim(e); const p = pick(); hover = p && 'pane' in p ? p.pane! : -1
    canvas.style.cursor = p ? 'pointer' : 'grab'
  }
  const up = (e: PointerEvent) => {
    const h = held; held = null
    if (!h || h.moved || e.target !== canvas || Math.abs(e.clientY - h.y) > 8) return
    aim(e); const p = pick(); if (!p) return
    if ('house' in p) { const i = p.house!, l = lots[i], sum = RENTS[i % 5]; toHouse(i, 26, () => { tagAt = new Vector3(l.x, l.h + 0.5, l.z); tagEnd = time + 2.6; hooks.tag(0, 0, `+ KES ${sum.toLocaleString('en-KE')}`) }) }
    else { const i = 'pane' in p ? p.pane! : target; lit.delete(i); toWindow(i, 26, () => { land(i); tagAt = spots[i].clone().add(new Vector3(0, 0.5, 0)); tagEnd = time + 2.6; hooks.tag(0, 0, `${unitName(i)} paid`) }) }
  }
  const drop = () => { held = null; px = py = 0; hover = -1 }
  canvas.addEventListener('pointerdown', down); window.addEventListener('pointermove', move, { passive: true }); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', drop); document.addEventListener('pointerleave', drop)

  const size = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight; if (!w || !h) return
    gl.setPixelRatio(Math.min(devicePixelRatio || 1, wide() ? 1.75 : 1.6)); gl.setSize(w, h, false)
    gl.getDrawingBufferSize(shared.uSize.value); cam.aspect = w / h
    shared.uVeil.value = wide() ? [0.16, 0.5, 0.12, 1] : [0.34, 0.56, 0, 0]
    if (wide()) cam.setViewOffset(w, h, -w * 0.125, -h * 0.02, w, h); else cam.setViewOffset(w, h, 0, -h * 0.2, w, h)
    cam.updateProjectionMatrix(); if (!on) draw(0)
  }
  const watch = new ResizeObserver(size); watch.observe(canvas)

  // Where the camera stands for each view: how far, how high, which way, and what it looks at
  const VIEWS: Record<Mode, [number, number, number, number, number]> = { pay: [31, 0.56, 0.72, 4.6, 0], remind: [28.5, 0.46, 0.9, 5, 0], lease: [25, 0.36, 0.5, 5, 0], meter: [29, 0.42, 0.72, 4.8, 0], report: [45, 0.56, 0.9, 2.6, 4.5] }
  const eye = [44, 0.8, 0.2, 3, 0]

  function draw(dt: number) {
    time += dt; shared.uTime.value = time
    grow = Math.min(2.2, grow + dt)
    morph = near(morph, mode === 'report' ? 1 : 0, 3.6, dt); shared.uMorph.value = morph
    notesOn = near(notesOn, mode === 'remind' ? 1 : 0, 5, dt); ringsOn = near(ringsOn, mode === 'meter' ? 1 : 0, 5, dt)

    for (let i = 0; i < lots.length; i++) {
      const l = lots[i], g = ease((grow - 0.15 - l.far * 0.09) / 0.95), flat = l.bar || Math.min(l.h, 0.7)
      const h = Math.max(0.02, (l.h + (flat - l.h) * morph) * g)
      o.position.set(l.x, 0, l.z); o.rotation.set(0, 0, 0); o.scale.set(l.w, h, l.d); o.updateMatrix(); houses.setMatrixAt(i, o.matrix)
    }
    houses.instanceMatrix.needsUpdate = true
    tanked.forEach((i, k) => { const l = lots[i], g = ease((grow - 0.15 - l.far * 0.09) / 0.95) * (1 - morph); o.position.set(l.x - l.w * 0.25, l.h * g, l.z - l.d * 0.2); o.scale.setScalar(Math.max(0.001, g)); o.updateMatrix(); tanks.setMatrixAt(k, o.matrix) })
    tanks.instanceMatrix.needsUpdate = true
    tower.scale.y = Math.max(0.02, ease((grow - 0.1) / 1.2))

    // Rent coming in: always somewhere in the city, and on the tower while payments are shown
    if (grow > 1.4) {
      ambient -= dt
      if (ambient < 0 && morph < 0.2) { ambient = 0.85 + rnd(time) * 0.7; const near6 = lots.map((l, i) => ({ l, i })).filter(({ l }) => l.far < 5.2); toHouse(near6[Math.floor(rnd(time, 5) * near6.length)].i, 11) }
      wait -= dt
      if (wait < 0) {
        if (mode === 'pay') { const i = target = DUE[next % DUE.length]; next++; lit.delete(DUE[(next + 5) % DUE.length]); lit.delete(i); wait = 3.9; toWindow(i, 15, () => { land(i); shown = i; if (mode === 'pay') hooks.paid({ unit: unitName(i), amount: RENTS[i % 5] }) }) }
        else if (mode === 'lease') { target = VACANT; lit.delete(VACANT); wait = 9; setTimeout(() => { if (mode === 'lease') land(VACANT) }, 2600) }
      }
    }
    let k = 0
    for (let n = 0; n < RUNS; n++) {
      const r = runs[n]
      if (r) { r.s += r.v * dt; if (!r.done && r.s >= r.total) { r.done = true; r.end() } }
      for (let j = 0; j < TAIL; j++, k++) {
        const s = r ? r.s - j * 0.17 : -1
        if (!r || s < 0 || s > r.total) o.scale.setScalar(0.0001); else { o.position.copy(along(r, s)); o.scale.setScalar(0.15 * (1 - j / TAIL) + 0.015) }
        o.updateMatrix(); trail.setMatrixAt(k, o.matrix)
      }
      if (r && r.s > r.total + TAIL * 0.17) runs[n] = null
    }
    trail.instanceMatrix.needsUpdate = true

    for (let i = 0; i < panes; i++) {
      const owes = !lit.has(i)
      c.copy(owes ? dark : shades[i])
      if (owes && notesOn > 0.02) c.lerp(white, notesOn * (0.5 + 0.5 * Math.sin(time * 5 + i)) * 0.92)
      if (mode === 'lease' && i === VACANT && owes) c.lerp(white, 0.5 + 0.5 * Math.sin(time * 6))
      if (i === hot) c.lerp(flash, Math.max(0, 1 - (time - hotAt) / 3.4))
      if (i === hover) c.lerp(white, 0.7)
      if (ringsOn > 0.02) { const y = (time * 2.6) % (TOP + 2), d = Math.abs(spots[i].y - y); c.lerp(flash, ringsOn * Math.exp(-d * 2.4) * 0.9) }
      glass.setColorAt(i, c)
    }
    if (glass.instanceColor) glass.instanceColor.needsUpdate = true
    body.material = vc

    const age = time - hotAt
    if (hot >= 0 && age < 3) { glow.position.copy(spots[hot]).add(at.set(0.3, 0, 0.3)); glow.scale.setScalar(2.2 + Math.min(1, age * 5) * 2.6); glow.material.opacity = Math.max(0, 1 - age / 2.6) } else glow.material.opacity = 0

    for (let i = 0; i < NOTES; i++) {
      const w = spots[DUE[i % DUE.length]], left = DUE[i % DUE.length] < COLS * FLOORS, t = (time * 0.36 + i * 0.618) % 1, s = notesOn * Math.sin(t * Math.PI)
      o.position.set(w.x + (left ? 0 : 0.4 + t * 1.5), w.y + t * 2.8, w.z + (left ? 0.4 + t * 1.5 : 0)); o.rotation.set(-0.35, 0.78, 0); o.scale.setScalar(Math.max(0.0001, s)); o.updateMatrix(); notes.setMatrixAt(i, o.matrix)
    }
    o.rotation.set(0, 0, 0); notes.instanceMatrix.needsUpdate = true
    rings.forEach((r, i) => { const t = (time * 0.26 + i / 3) % 1; r.position.y = 0.2 + t * (TOP + 0.6); r.material.opacity = ringsOn * Math.min(1, Math.sin(t * Math.PI) * 2.4); r.visible = ringsOn > 0.02 })

    // Camera
    const v = VIEWS[mode], far = wide() ? 1 : mode === 'lease' ? 1.62 : 1.45
    if (!held) { turn = near(turn, 0, 0.35, dt) + spin * dt }
    const q = dt ? 2.1 : 99
    eye[0] = near(eye[0], v[0] * far, q, dt || 1); eye[1] = near(eye[1], v[1], q, dt || 1); eye[2] = near(eye[2], v[2], q, dt || 1); eye[3] = near(eye[3], v[3], q, dt || 1); eye[4] = near(eye[4], v[4], q, dt || 1)
    sx = near(sx, px, 3, dt); sy = near(sy, py, 3, dt)
    const a = eye[2] + turn - sx * 0.22 + Math.sin(time * 0.11) * 0.07, e = eye[1] + sy * 0.12
    cam.position.set(eye[4] + Math.sin(a) * Math.cos(e) * eye[0], eye[3] + Math.sin(e) * eye[0], Math.cos(a) * Math.cos(e) * eye[0]); cam.lookAt(eye[4], eye[3], 0); cam.updateMatrixWorld()
    gl.render(scene, cam)

    const spot = mode === 'report' ? at.set(0, TOP + 0.6, 0) : at.copy(spots[mode === 'lease' ? VACANT : mode === 'pay' ? shown : 27])
    const [ax, ay] = place(spot.clone()); hooks.anchor(ax, ay)
    if (hover >= 0) { const [x, y] = place(spots[hover].clone()); hooks.tag(x, y - 26, `${unitName(hover)} ${lit.has(hover) ? 'paid' : hover === VACANT ? 'vacant' : 'owing'}`) }
    else if (tagAt && time < tagEnd) { const [x, y] = place(tagAt.clone()); hooks.tag(x, y - 14, '') } else { tagAt = null; hooks.tag(0, 0, null) }
  }
  const loop = (t: number) => { id = requestAnimationFrame(loop); const dt = Math.min(0.05, (t - last) / 1000 || 0); last = t; draw(dt) }
  size()
  return {
    mode(m) { mode = m; wait = 0.7; if (!on) { grow = 3; morph = m === 'report' ? 1 : 0; draw(0) } },
    run(v) { if (v === on) return; on = v; if (v) { last = performance.now(); id = requestAnimationFrame(loop) } else cancelAnimationFrame(id) },
    dispose() {
      cancelAnimationFrame(id); watch.disconnect(); canvas.removeEventListener('pointerdown', down); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', drop); document.removeEventListener('pointerleave', drop)
      trash.forEach((x) => x.dispose()); houses.dispose(); tanks.dispose(); glass.dispose(); trail.dispose(); notes.dispose(); gl.dispose()
    },
  }
}
