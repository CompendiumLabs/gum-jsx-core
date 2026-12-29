import { rect_path, svg_font_family } from './engine/svg_geometry'
import type { Drawing, TextDraw } from './engine/drawing'
import { is_owned_fragment, type Fragment } from './engine/fragment'
import type { Rect, RectRadii } from './engine/geometry'
import { path_data } from './engine/path'
import { prepare_render } from './engine/output'
import { DEFAULT_OUTPUT_PRECISION, output_number_formatter } from './engine/output_number'
import type { OutputPrecision } from './engine/output_number'

type SvgOptions = Readonly<{ title?: string; background?: string; id_prefix?: string; precision?: OutputPrecision }>
const IDENTITY = [1, 0, 0, 1, 0, 0] as const

// Escape text and quoted attributes; drawing records never contain raw SVG markup.
function escape_xml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

// Layout values are already final pixels. Serialization performs no unit conversion.
function rect_attributes(rect: Rect, number: (value: number) => string): string {
  const { x, y, width, height } = rect
  return `x="${number(x)}" y="${number(y)}" width="${number(width)}" height="${number(height)}"`
}

// SVG rects have one radius pair; separate corners need an outline of exact arcs.
// Use the same outline for decoration and clipping so their edges coincide.
function render_rect(rect: Rect, number: (value: number) => string, radius?: RectRadii, paint = ''): string {
  if (!radius || 'x' in radius || rect.width === 0 || rect.height === 0) {
    const rounded = radius && 'x' in radius ? ` rx="${number(radius.x)}" ry="${number(radius.y)}"` : ''
    return `<rect ${rect_attributes(rect, number)}${rounded}${paint ? ` ${paint}` : ''}/>`
  }
  const d = rect_path(rect, radius, number)
  return `<path d="${d}"${paint ? ` ${paint}` : ''}/>`
}

function render_text(draw: TextDraw, number: (value: number) => string, spans?: string): string {
  const family = svg_font_family(draw.font_family)
  const anchor = draw.text_anchor ?? 'middle'
  const typography = (draw.font_weight === undefined || draw.font_weight === 400 ? '' : ` font-weight="${number(draw.font_weight)}"`)
    + ((draw.font_style === undefined || draw.font_style === 'normal') && !draw.font_oblique ? ''
      : ` font-style="${draw.font_oblique ? 'oblique 12deg' : draw.font_style}"`)
  return `<text x="${number(draw.origin.x + (anchor === 'middle' ? draw.advance / 2 : 0))}" y="${number(draw.origin.y)}"`
    + (anchor === 'start' ? '' : ` text-anchor="${anchor}"`)
    + ` font-family="${escape_xml(family)}" font-size="${number(draw.font_size)}" fill="${escape_xml(draw.fill)}"`
    + typography
    + `${spans === undefined && draw.opacity !== undefined && draw.opacity !== 1 ? ` opacity="${number(draw.opacity)}"` : ''}>${spans ?? escape_xml(draw.text)}</text>`
}

// Share typography within a line, keeping each word's measured position and
// separate opacity compositing. Color clusters retain their centered anchors.
function render_drawings(drawings: readonly Drawing[], number: (value: number) => string,
  usage: Usage): string[] {
  const result: string[] = []
  for (let index = 0; index < drawings.length; index++) {
    const first = drawings[index]
    if (first.kind === 'text') usage.text++
    if (first.kind === 'image') usage.image++
    let end = index + 1
    if (first.kind === 'text' && first.text_anchor === 'start' && first.color_font === false) {
      while (end < drawings.length) {
        const next = drawings[end]
        if (next.kind !== 'text' || next.text_anchor !== first.text_anchor || next.color_font !== first.color_font
          || next.origin.y !== first.origin.y || next.font_family !== first.font_family || next.font_size !== first.font_size
          || next.font_weight !== first.font_weight || next.font_style !== first.font_style
          || next.font_oblique !== first.font_oblique || next.fill !== first.fill || next.opacity !== first.opacity) break
        end++
      }
    }
    if (first.kind !== 'text' || end === index + 1) {
      result.push(render_drawing(first, number))
      continue
    }
    const spans: string[] = []
    for (; index < end; index++) {
      const word = drawings[index] as TextDraw
      const opacity = word.opacity !== undefined && word.opacity !== 1 ? ` opacity="${number(word.opacity)}"` : ''
      spans.push(`<tspan x="${number(word.origin.x)}"${opacity}>${escape_xml(word.text)}</tspan>`)
    }
    result.push(render_text(first, number, spans.join('')))
    index--
  }
  return result
}

// Each drawing kind has an explicit vocabulary, with no arbitrary attribute injection.
function render_drawing(draw: Drawing, number: (value: number) => string): string {
  if (draw.kind === 'image') {
    return `<image ${rect_attributes(draw.rect, number)} xlink:href="${escape_xml(draw.data)}"`
      + ` preserveAspectRatio="none"${draw.opacity !== undefined && draw.opacity !== 1 ? ` opacity="${number(draw.opacity)}"` : ''}/>`
  }
  if (draw.kind === 'text') return render_text(draw, number)
  const { fill, stroke, stroke_width, stroke_linecap = 'butt',
    stroke_linejoin = 'miter', stroke_miterlimit = 4 } = draw
  const paint = `fill="${escape_xml(fill)}" stroke="${escape_xml(stroke)}"`
    + ` stroke-width="${number(stroke_width)}" stroke-linecap="${stroke_linecap}"`
    + ` stroke-linejoin="${stroke_linejoin}" stroke-miterlimit="${number(stroke_miterlimit)}"`
    + (draw.stroke_dasharray?.some(value => value > 0) ? ` stroke-dasharray="${draw.stroke_dasharray.map(number).join(' ')}"` : '')
    + (draw.opacity !== undefined && draw.opacity !== 1 ? ` opacity="${number(draw.opacity)}"` : '')
  switch (draw.kind) {
    case 'rect': return render_rect(draw.rect, number, draw.radius, paint)
    case 'ellipse': {
      const { center, radius } = draw
      return `<ellipse cx="${number(center.x)}" cy="${number(center.y)}" rx="${number(radius.x)}" ry="${number(radius.y)}" ${paint}/>`
    }
    case 'path': return `<path d="${path_data(draw.commands, number)}" ${paint}/>`
  }
}

// Cache one precision per immutable subtree. A document owns its clip IDs,
// so only retain markup that has no references to child definitions.
type Usage = { image: number; text: number }
type Markup = Usage & { precision: OutputPrecision; body: string }
const markup = new WeakMap<Fragment, Markup>()

// Render an immutable result, allocating definition IDs only within this document.
function render_svg(fragment: Fragment, options: SvgOptions = {}): string {
  const { width, height } = fragment.size
  const { title, background, id_prefix = 'gum', precision = DEFAULT_OUTPUT_PRECISION } = options
  const number = output_number_formatter(precision)
  if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(id_prefix)) {
    throw new TypeError('SVG id_prefix must be an identifier')
  }
  const definitions: string[] = []
  const clips = new Map<Fragment, string>()
  const path_clips = new Map<Fragment, string>()
  const usage: Usage = { image: 0, text: 0 }
  let references = 0

  // Shared fragments reuse their local clip definition across placements.
  function render_fragment(node: Fragment): string {
    let clip = ''
    if (node.clip) {
      let id = clips.get(node)
      if (!id) {
        id = `${id_prefix}-clip-${clips.size}`
        clips.set(node, id)
        const rect = render_rect(node.clip, number, node.clip.radius)
        definitions.push(`<clipPath id="${id}" clipPathUnits="userSpaceOnUse">${rect}</clipPath>`)
      }
      clip = ` clip-path="url(#${id})"`
    }
    let path_clip = ''
    if (node.clip_path !== undefined) {
      let id = path_clips.get(node)
      if (!id) {
        id = `${id_prefix}-path-clip-${path_clips.size}`
        path_clips.set(node, id)
        definitions.push(`<clipPath id="${id}" clipPathUnits="userSpaceOnUse"><path d="${path_data(node.clip_path, number)}"/></clipPath>`)
      }
      path_clip = ` clip-path="url(#${id})"`
    }
    // Count repeated references too, even when the definition already exists.
    if (clip || path_clip) references++
    let body = render_content(node)
    if (path_clip) body = `<g${path_clip}>${body}</g>`
    return clip ? `<g${clip}>${body}</g>` : body
  }

  function render_content(node: Fragment): string {
    const cached = markup.get(node)
    if (cached?.precision === precision) {
      usage.image += cached.image
      usage.text += cached.text
      return cached.body
    }
    const before = references
    const { image, text } = usage
    const parts = render_drawings(node.draw, number, usage)
    for (const child of node.children) {
      const { x, y } = child.offset
      let transform = x !== 0 || y !== 0 ? `translate(${number(x)} ${number(y)})` : ''
      if (child.transform?.some((value, index) => value !== IDENTITY[index])) {
        if (transform) transform += ' '
        transform += `matrix(${child.transform.map(number).join(' ')})`
      }
      const body = render_fragment(child.fragment)
      parts.push(transform ? `<g transform="${transform}">${body}</g>` : body)
    }

    const body = parts.join('')
    if (before === references && is_owned_fragment(node)) {
      markup.set(node, { precision, body, image: usage.image - image, text: usage.text - text })
    }
    return body
  }

  const body = render_fragment(prepare_render(fragment))
  const image_namespace = usage.image ? ' xmlns:xlink="http://www.w3.org/1999/xlink"' : ''
  // Establish inherited text settings once, including when embedded in a styled page.
  const text_defaults = usage.text
    ? ' text-anchor="start" font-weight="400" font-style="normal" xml:space="preserve"' : ''
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg"${image_namespace} width="${number(width)}" height="${number(height)}"`,
    ` viewBox="0 0 ${number(width)} ${number(height)}" overflow="hidden"${text_defaults}>`]
  if (title !== undefined) parts.push(`<title>${escape_xml(title)}</title>`)
  if (definitions.length) parts.push(`<defs>${definitions.join('')}</defs>`)
  if (background !== undefined) {
    parts.push(`<rect width="${number(width)}" height="${number(height)}" fill="${escape_xml(background)}"/>`)
  }
  return [...parts, body, '</svg>'].join('')
}

export { render_svg }
export type { SvgOptions }
