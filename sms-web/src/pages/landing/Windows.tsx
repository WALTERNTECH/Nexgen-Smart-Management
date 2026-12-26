import { useEffect, useRef } from 'react'
import { calm } from './parts'

const TONES = {
  ink: { off: [14, 17, 21], on: [44, 37, 18], hot: [227, 182, 47] },
  night: { off: [17, 21, 26], on: [112, 88, 24], hot: [255, 211, 90] },
  gold: { off: [224, 179, 44], on: [213, 168, 34], hot: [255, 224, 138] },
} as const

/** A moving wall of windows. Lights go on and off by themselves, and follow the pointer. */
export function Windows({ tone = 'ink' }: { tone?: keyof typeof TONES }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const el = ref.current!, x = el.getContext('2d')!, t = TONES[tone], host = el.parentElement!
    let cols = 0, rows = 0, v = new Float32Array(0), to = new Float32Array(0), id = 0, last = 0, mx = -999, my = -999, w = 46, h = 58
    const size = () => {
      const W = el.clientWidth, H = el.clientHeight, d = Math.min(devicePixelRatio || 1, 1.5)
      if (W < 700) { w = 34; h = 44 } else { w = 46; h = 58 }
      el.width = W * d; el.height = H * d; x.setTransform(d, 0, 0, d, 0, 0)
      cols = Math.ceil(W / w); rows = Math.ceil(H / h); v = new Float32Array(cols * rows); to = Float32Array.from(v, () => (Math.random() < 0.24 ? 0.4 + Math.random() * 0.6 : 0)); v.set(to); draw()
    }
    const draw = () => {
      x.clearRect(0, 0, el.width, el.height)
      for (let i = 0; i < v.length; i++) {
        const cx = (i % cols) * w, cy = Math.floor(i / cols) * h, far = Math.hypot(cx + w / 2 - mx, cy + h / 2 - my), near = Math.max(0, 1 - far / 170)
        const mix = (k: 0 | 1 | 2) => { const a = t.off[k] + (t.on[k] - t.off[k]) * v[i]; return Math.round(a + (t.hot[k] - a) * near * near * 0.9) }
        x.fillStyle = `rgb(${mix(0)},${mix(1)},${mix(2)})`; x.fillRect(cx + 5, cy + 5, w - 10, h - 12)
      }
    }
    const loop = (now: number) => {
      id = requestAnimationFrame(loop); if (now - last < 40) return; last = now
      for (let k = 0; k < Math.max(1, v.length / 260); k++) { const i = Math.floor(Math.random() * v.length); to[i] = Math.random() < 0.3 ? 0.4 + Math.random() * 0.6 : 0 }
      for (let i = 0; i < v.length; i++) v[i] += (to[i] - v[i]) * 0.06
      draw()
    }
    const move = (e: PointerEvent) => { const r = el.getBoundingClientRect(); mx = e.clientX - r.left; my = e.clientY - r.top }
    const away = () => { mx = my = -999 }
    const io = new IntersectionObserver(([e]) => { cancelAnimationFrame(id); if (e.isIntersecting && !calm()) id = requestAnimationFrame(loop) })
    const ro = new ResizeObserver(size); size(); ro.observe(el); io.observe(el); host.addEventListener('pointermove', move, { passive: true }); host.addEventListener('pointerleave', away)
    return () => { cancelAnimationFrame(id); io.disconnect(); ro.disconnect(); host.removeEventListener('pointermove', move); host.removeEventListener('pointerleave', away) }
  }, [tone])
  return <canvas ref={ref} className="wn" aria-hidden />
}
