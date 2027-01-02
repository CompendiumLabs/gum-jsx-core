import { freeze_owned } from '../lib/immutable'
import { finite, nonnegative } from '../lib/checks'
import { make_point, make_rect, read_point, clamp_radii } from './geometry'
import type { Point, PointValue, RectRadii, RectRadiiValue, Rect as PixelRect, Transform } from './geometry'
import { copy_path, path_bounds, transform_path } from './path'
import type { PathCommand } from './path'
import type { LineCap, LineJoin, FontStyle } from './style'
import type { FontGlyph } from './fonts'

type Paint = Readonly<{
  fill: string
  stroke: string
  stroke_width: number
  stroke_linecap?: LineCap
  stroke_linejoin?: LineJoin
  stroke_miterlimit?: number
  stroke_dasharray?: readonly number[]
  opacity?: number
}>
type RectDraw = Readonly<{ kind: 'rect'; rect: PixelRect; radius?: RectRadii } & Paint>
type EllipseDraw = Readonly<{ kind: 'ellipse'; center: Point; radius: Point } & Paint>
type PathDraw = Readonly<{
  kind: 'path'; commands: readonly PathCommand[]; bounds: PixelRect | null
} & Paint>
// Images carry opacity but cannot carry vector fill or stroke settings.
type ImageDraw = Readonly<{ kind: 'image'; rect: PixelRect; data: string; opacity?: number }
  & { [Key in Exclude<keyof Paint, 'opacity'>]?: never }>
// Live text needs a host font. Core retains the measured advance and ink bounds.
type TextDraw = Readonly<{
  kind: 'text'; text: string; origin: Point; advance: number
  font_family: string; font_size: number; fill: string; opacity?: number
  font_weight?: number; font_style?: FontStyle; font_oblique?: boolean
  color_font?: boolean
  text_anchor?: 'start' | 'middle'
  glyphs?: readonly FontGlyph[]
  bounds: PixelRect | null
} & { [Key in Exclude<keyof Paint, 'fill' | 'opacity'>]?: never }>
type TextFont = Readonly<{
  family: string; size: number; weight?: number; style?: FontStyle; oblique?: boolean; color?: boolean
  font_data?: () => ArrayBuffer
}>
type Drawing = RectDraw | EllipseDraw | PathDraw | ImageDraw | TextDraw

// A live fill and its paragraph-level halo share one shaped run, at different
// local origins. Keep font readers out of serialized drawing data.
type GlyphRun = Readonly<{
  text: TextDraw; origin: Point; font_data: () => ArrayBuffer
}>
const runs = new WeakMap<Drawing, GlyphRun>()
function glyph_run(draw: Drawing): GlyphRun | undefined {
  return runs.get(draw)
}

const owned_drawings = new WeakSet<Drawing>()
function own_drawing<T extends Drawing>(draw: T): T {
  owned_drawings.add(draw)
  return freeze_owned(draw)
}

// Own paint records at the drawing boundary, including optional SVG stroke policy.
function copy_paint(paint: Paint): Paint {
  const { fill, stroke, stroke_width, stroke_linecap = 'butt',
    stroke_linejoin = 'miter', stroke_miterlimit = 4, opacity = 1 } = paint
  nonnegative(stroke_width, 'stroke_width')
  nonnegative(stroke_miterlimit, 'stroke_miterlimit')
  if (stroke_miterlimit < 1) throw new RangeError('stroke_miterlimit must be at least 1')
  if (!['butt', 'round', 'square'].includes(stroke_linecap)
    || !['miter', 'round', 'bevel'].includes(stroke_linejoin)) {
    throw new TypeError('Unknown stroke cap or join')
  }
  if (typeof fill !== 'string' || typeof stroke !== 'string') {
    throw new TypeError('Drawing paints must be strings')
  }
  finite(opacity, 'opacity')
  if (opacity < 0 || opacity > 1) throw new RangeError('opacity must be between 0 and 1')
  const stroke_dasharray = freeze_owned((paint.stroke_dasharray ?? []).map(value => nonnegative(value, 'stroke_dasharray')))
  return freeze_owned({
    fill, stroke, stroke_width, stroke_linecap, stroke_linejoin, stroke_miterlimit,
    stroke_dasharray, opacity,
  })
}

// Drawing commands contain final geometry and paint; the renderer only serializes.
function draw_rect(rect: PixelRect, paint: Paint, radius: RectRadiiValue = make_point()): RectDraw {
  const { x, y, width, height } = rect
  const bounds = make_rect(x, y, width, height)
  return own_drawing({
    kind: 'rect', rect: bounds, radius: clamp_radii(radius, bounds),
    ...copy_paint(paint),
  })
}

function draw_ellipse(center_value: PointValue, radius_value: PointValue, paint: Paint): EllipseDraw {
  const center = read_point(center_value, 'center'), radius = read_point(radius_value, 'radius')
  nonnegative(radius.x, 'radius.x'); nonnegative(radius.y, 'radius.y')
  return own_drawing({
    kind: 'ellipse', center: make_point(center.x, center.y),
    radius: make_point(radius.x, radius.y), ...copy_paint(paint),
  })
}

// Optional precise bounds come from a font provider; other paths use a control hull.
function draw_path(
  commands: readonly PathCommand[], paint: Paint, ink?: PixelRect | null,
): PathDraw {
  const path = copy_path(commands)
  const bounds = ink === undefined ? path_bounds(path) : ink
  return own_drawing({
    kind: 'path', commands: path, ...copy_paint(paint),
    bounds: bounds && make_rect(bounds.x, bounds.y, bounds.width, bounds.height),
  })
}

// Native glyph backends can stroke the run directly. Only materialize the
// transformed outline if a vector backend, picker, or serializer asks for it.
function draw_halo(text: TextDraw | undefined, commands: readonly PathCommand[],
  matrix: Transform, paint: Paint, bounds: PixelRect | null): PathDraw {
  const run = text && glyph_run(text)
  if (!run) return draw_path(transform_path(commands, matrix), paint, bounds)
  const source = copy_path(commands)
  let path: readonly PathCommand[] | undefined
  const halo = own_drawing<PathDraw>({
    kind: 'path', ...copy_paint(paint), bounds,
    get commands() { return path ??= transform_path(source, matrix) },
  })
  runs.set(halo, freeze_owned({ ...run, origin: make_point(matrix[4], matrix[5]) }))
  return halo
}

function draw_image(rect: PixelRect, data: string, opacity = 1): ImageDraw {
  if (typeof data !== 'string' || !data.startsWith('data:image/png;base64,')) {
    throw new TypeError('Image drawing requires a base64 PNG data URL')
  }
  finite(opacity, 'opacity')
  if (opacity < 0 || opacity > 1) throw new RangeError('opacity must be between 0 and 1')
  return own_drawing({ kind: 'image', rect: make_rect(rect.x, rect.y, rect.width, rect.height), data, opacity })
}

// The origin is the baseline start of a measured advance. Color clusters default
// to a centered anchor; ordinary live runs start at their measured position.
function draw_text(
  text: string, origin_value: PointValue, advance: number, font: TextFont,
  paint: Pick<Paint, 'fill' | 'opacity'>, bounds: PixelRect | null,
  anchor: 'start' | 'middle' = 'middle',
  glyphs?: readonly FontGlyph[],
): TextDraw {
  const origin = read_point(origin_value, 'origin')
  const { fill, opacity = 1 } = paint
  if (typeof text !== 'string' || !text) throw new TypeError('Text drawing requires text')
  if (typeof font.family !== 'string' || !font.family) throw new TypeError('Text drawing requires a font family')
  if (typeof fill !== 'string') throw new TypeError('Drawing paints must be strings')
  nonnegative(advance, 'advance'); nonnegative(font.size, 'font_size')
  if (font.weight !== undefined && (!Number.isFinite(font.weight) || font.weight < 1 || font.weight > 1000)) {
    throw new TypeError('Text font weight must be between 1 and 1000')
  }
  if (font.style !== undefined && !['normal', 'italic'].includes(font.style)) throw new TypeError('Unknown text font style')
  if (font.oblique !== undefined && typeof font.oblique !== 'boolean') throw new TypeError('Text oblique must be boolean')
  if (font.color !== undefined && typeof font.color !== 'boolean') throw new TypeError('Text color font must be boolean')
  if (!['start', 'middle'].includes(anchor)) throw new TypeError('Unknown text anchor')
  finite(opacity, 'opacity')
  if (opacity < 0 || opacity > 1) throw new RangeError('opacity must be between 0 and 1')
  const draw = own_drawing<TextDraw>({
    kind: 'text', text, origin: make_point(origin.x, origin.y), advance,
    font_family: font.family, font_size: font.size, fill, opacity,
    ...(font.weight === undefined ? {} : { font_weight: font.weight }),
    ...(font.style === undefined ? {} : { font_style: font.style }),
    ...(font.oblique === undefined ? {} : { font_oblique: font.oblique }),
    ...(font.color === undefined ? {} : { color_font: font.color }),
    ...(anchor === 'middle' ? {} : { text_anchor: anchor }),
    ...(glyphs === undefined ? {} : { glyphs: freeze_owned(glyphs.map(glyph => {
      if (!Number.isInteger(glyph.id) || glyph.id < 0 || glyph.id > 65535 || typeof glyph.text !== 'string') {
        throw new TypeError('Text glyph requires a valid ID and text')
      }
      return freeze_owned({ id: glyph.id, text: glyph.text,
        x: finite(glyph.x, 'glyph.x'), y: finite(glyph.y, 'glyph.y'),
        advance: nonnegative(glyph.advance, 'glyph.advance') })
    })) }),
    bounds: bounds && make_rect(bounds.x, bounds.y, bounds.width, bounds.height),
  })
  if (draw.glyphs && font.font_data && !font.color) {
    runs.set(draw, freeze_owned({ text: draw, origin: draw.origin, font_data: font.font_data }))
  }
  return draw
}

// Reconnect a serialized run to the exact face that supplied its glyph IDs.
function copy_text(draw: TextDraw, font_data?: () => ArrayBuffer): TextDraw {
  return draw_text(draw.text, draw.origin, draw.advance,
    { family: draw.font_family, size: draw.font_size, weight: draw.font_weight,
      style: draw.font_style, oblique: draw.font_oblique, color: draw.color_font, font_data },
    draw, draw.bounds, draw.text_anchor, draw.glyphs)
}

function copy_drawing(draw: Drawing): Drawing {
  if (owned_drawings.has(draw)) return draw
  switch (draw.kind) {
    case 'rect': return draw_rect(draw.rect, draw, draw.radius)
    case 'ellipse': return draw_ellipse(draw.center, draw.radius, draw)
    case 'path': return draw_path(draw.commands, draw, draw.bounds)
    case 'image': return draw_image(draw.rect, draw.data, draw.opacity)
    case 'text': return copy_text(draw)
    default: throw new TypeError('Unknown drawing kind')
  }
}

// Strokes straddle geometry. Curves use conservative bounds, enlarged for caps
// and miter joins. Zero-area rects/ellipses paint nothing; a stroked line can.
function drawing_ink(draw: Drawing): PixelRect | null {
  if (draw.opacity === 0) return null
  if (draw.kind === 'image') return draw.rect.width && draw.rect.height ? draw.rect : null
  // A color glyph paints its own palette, whatever the requested fill.
  if (draw.kind === 'text') {
    if (draw.color_font === false && draw.fill === 'none') return null
    return draw.bounds?.width && draw.bounds.height ? draw.bounds : null
  }
  let bounds: PixelRect | null
  switch (draw.kind) {
    case 'rect': bounds = draw.rect; break
    case 'ellipse': {
      const { center, radius } = draw
      bounds = make_rect(center.x - radius.x, center.y - radius.y, 2 * radius.x, 2 * radius.y)
      break
    }
    case 'path': bounds = draw.bounds; break
  }
  if (!bounds) return null
  const { x, y, width, height } = bounds
  if (draw.kind !== 'path' && (width === 0 || height === 0)) return null
  const stroke = draw.stroke !== 'none' && draw.stroke_width > 0
  if (!stroke && (draw.fill === 'none' || width === 0 || height === 0)) return null
  if (width === 0 && height === 0 && (draw.stroke_linecap ?? 'butt') === 'butt') return null

  let factor = 1
  if (stroke && draw.kind === 'path') {
    if ((draw.stroke_linejoin ?? 'miter') === 'miter') {
      let segments = 0
      for (const command of draw.commands) {
        if (command.kind !== 'M' && ++segments > 1) {
          factor = draw.stroke_miterlimit ?? 4
          break
        }
      }
    }
    if (draw.stroke_linecap === 'square') factor = Math.max(factor, Math.SQRT2)
  }
  const pad = stroke ? draw.stroke_width * factor / 2 : 0
  return make_rect(x - pad, y - pad, width + 2 * pad, height + 2 * pad)
}

export { draw_rect, draw_ellipse, draw_path, draw_image, draw_text, draw_halo, glyph_run, copy_text, copy_drawing, drawing_ink }
export type { Paint, RectDraw, EllipseDraw, PathDraw, ImageDraw, TextDraw, TextFont, Drawing, GlyphRun }
