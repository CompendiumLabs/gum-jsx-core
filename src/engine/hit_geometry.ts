import { drawing_ink } from './drawing'
import type { Drawing } from './drawing'
import { inside_clip, make_rect, transform_point } from './geometry'
import type { Clip, Point, Rect, Transform } from './geometry'
import { inside_path } from './path'
import type { HitArea } from './target'
import type { PathCommand } from './path'

// Distances are in page pixels, even inside a rotated or scaled placement.
// Infinity means the drawing did not meet the requested tolerance.
type Region = {
  bounds: Rect
  test: (local: Point, point: Point, padding: number) => number
}
type Edge = { a: Point; b: Point; radius: number }

function distance(p: Point, a: Point, b: Point): number {
  const x = p.x - a.x, y = p.y - a.y
  const dx = b.x - a.x, dy = b.y - a.y
  const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(x - t * dx, y - t * dy)
}

function midpoint(a: Point, b: Point) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

// Subdivide only curved portions. The control hull bounds the error after
// projection into page space. A new move never joins the previous subpath.
function outline(matrix: Transform, radius: number) {
  const edges: Edge[] = []
  const [a, b, c, d] = matrix
  function line(p: Point, q: Point) {
    const x = q.x - p.x, y = q.y - p.y
    // Scale stroke width perpendicular to this segment, even under shear.
    const length = Math.hypot(x, y)
    const scale = length ? Math.hypot(d * x - c * y, a * y - b * x) / length
      : Math.hypot(a, b)
    edges.push({ a: p, b: q, radius: radius * scale })
  }
  function curve(p: Point, u: Point, v: Point, q: Point, depth = 0) {
    if (depth >= 16 || Math.max(distance(u, p, q), distance(v, p, q)) <= 0.1) return line(p, q)
    const l = midpoint(p, u), m = midpoint(u, v), r = midpoint(v, q)
    const s = midpoint(l, m), t = midpoint(m, r), center = midpoint(s, t)
    curve(p, l, s, center, depth + 1)
    curve(center, t, r, q, depth + 1)
  }
  const map = (x: number, y: number) => transform_point({ x, y }, matrix)
  function path(commands: readonly PathCommand[], close: boolean) {
    let start: Point | undefined, last: Point | undefined
    for (const command of commands) {
      if (command.kind === 'Z') {
        if (last && start && last !== start) line(last, start)
        last = start
        continue
      }
      const end = map(command.x, command.y)
      if (command.kind === 'M' || !last) {
        if (close && start && last && last !== start) line(last, start)
        start = end
      } else if (command.kind === 'C') {
        curve(last, map(command.x1, command.y1), map(command.x2, command.y2), end)
      } else if (command.kind === 'Q') {
        const control = map(command.x1, command.y1)
        const third = (p: Point) => ({ x: (p.x + 2 * control.x) / 3, y: (p.y + 2 * control.y) / 3 })
        curve(last, third(last), third(end), end)
      } else line(last, end)
      last = end
    }
    if (close && last && start && last !== start) line(last, start)
  }

  // Rectangles and ellipses share four optional rounded corners.
  function box({ x, y, width, height, radius }: Clip) {
    const zero = { x: 0, y: 0 }
    const { tl, tr, br, bl } = radius && 'tl' in radius ? radius
      : { tl: radius ?? zero, tr: radius ?? zero, br: radius ?? zero, bl: radius ?? zero }
    let last = map(x + tl.x, y)
    function corner(x: number, y: number, dx: number, dy: number, ex: number, ey: number) {
      const start = map(x + dx, y + dy), end = map(x + ex, y + ey)
      line(last, start)
      if (dx || dy || ex || ey) {
        const k = 1 - 4 * (Math.SQRT2 - 1) / 3
        curve(start, map(x + dx * k, y + dy * k), map(x + ex * k, y + ey * k), end)
      }
      last = end
    }
    corner(x + width, y, -tr.x, 0, 0, tr.y)
    corner(x + width, y + height, 0, -br.y, -br.x, 0)
    corner(x, y + height, bl.x, 0, 0, -bl.y)
    corner(x, y, 0, tl.y, tl.x, 0)
  }
  function test(point: Point, padding: number) {
    let nearest = Infinity
    for (const edge of edges) {
      const d = distance(point, edge.a, edge.b)
      if (d <= edge.radius + padding) nearest = Math.min(nearest, d)
    }
    return nearest
  }
  return { path, box, test }
}

function box_region(box: Clip, matrix: Transform, stroke = 0, bounds: Rect = box): Region {
  let edges: ReturnType<typeof outline> | undefined
  return { bounds, test(local, point, padding) {
    if (inside_clip(local, box)) return 0
    if (!padding && !stroke) return Infinity
    if (!edges) {
      edges = outline(matrix, stroke)
      edges.box(box)
    }
    return edges.test(point, padding)
  } }
}

function center_region(box: Rect, matrix: Transform): Region {
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  const center = transform_point({ x, y }, matrix)
  return { bounds: make_rect(x, y, 0, 0), test(_, point, padding) {
    const d = Math.hypot(point.x - center.x, point.y - center.y)
    return d <= padding ? d : Infinity
  } }
}

function paint_region(draw: Drawing, matrix: Transform, area?: HitArea): Region | undefined {
  const bounds = drawing_ink(draw)
  if (!bounds) return
  if (area === 'center') return center_region(bounds, matrix)
  if (area === 'bounds' || draw.kind === 'image' || draw.kind === 'text') return box_region(bounds, matrix)
  const stroke = draw.stroke === 'none' ? 0 : draw.stroke_width / 2
  if (draw.kind === 'rect') return box_region({ ...draw.rect, radius: draw.radius }, matrix, stroke, bounds)
  if (draw.kind === 'ellipse') {
    const { center, radius } = draw
    const rect = make_rect(center.x - radius.x, center.y - radius.y, 2 * radius.x, 2 * radius.y)
    return box_region({ ...rect, radius }, matrix, stroke, bounds)
  }

  const fill = draw.fill !== 'none'
  const edges = outline(matrix, stroke)
  // Dashed marks remain selectable across the gaps.
  edges.path(draw.commands, fill && !stroke)
  return { bounds, test(local, point, padding) {
    if (fill && inside_path(local, draw.commands)) return 0
    return edges.test(point, padding)
  } }
}

export { box_region, center_region, paint_region }
export type { Region }
