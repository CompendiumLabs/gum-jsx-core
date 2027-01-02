import { freeze_owned } from '../lib/immutable'
import { draw_path } from './drawing'
import type { Drawing } from './drawing'
import { make_fragment, is_owned_fragment, derived_fragment } from './fragment'
import type { Fragment } from './fragment'
import { identity, make_point, placement_transform } from './geometry'
import type { Rect, Transform } from './geometry'
import { transform_path } from './path'
import type { PathCommand } from './path'

// Ordinary paths keep a one-pixel stroke through fitting, including empty boxes.
function debug_box(rect: Rect, content: boolean, transform: Transform): Drawing {
  const { x, y, width, height } = rect
  const empty = width === 0 || height === 0
  const commands: readonly PathCommand[] = empty
    ? [{ kind: 'M', x, y }, { kind: 'L', x: x + width, y: y + height }]
    : [{ kind: 'M', x, y }, { kind: 'L', x: x + width, y },
      { kind: 'L', x: x + width, y: y + height },
      { kind: 'L', x, y: y + height }, { kind: 'Z' }]
  return draw_path(transform_path(commands, transform), {
    fill: 'none', stroke: content ? '#2563eb' : '#e11d48', stroke_width: 1,
    stroke_dasharray: content ? [4, 3] : [], stroke_linecap: empty ? 'round' : 'butt',
  })
}

// A branch's debug flags are immutable. The outlines themselves depend
// on each placement's transform.
const debug_flags = new WeakMap<Fragment, boolean>()
function has_debug(node: Fragment): boolean {
  if (node.debug) return true
  if (!node.children.length) return false
  const known = debug_flags.get(node)
  if (known !== undefined) return known
  const debug = node.children.some(child => has_debug(child.fragment))
  if (is_owned_fragment(node)) debug_flags.set(node, debug)
  return debug
}

// Lower rendering metadata to ordinary fragments after layout. Consuming debug
// flags makes preparation idempotent, including after a JSON round trip. Layout
// geometry and the original immutable tree remain unchanged.
function prepare_render(fragment: Fragment): Fragment {
  if (!has_debug(fragment)) return fragment
  const outlines: Drawing[] = []
  function visit(node: Fragment, transform: Transform): Fragment {
    if (node.debug) {
      outlines.push(debug_box({ x: 0, y: 0, ...node.size }, false, transform))
      if (node.content) outlines.push(debug_box(node.content, true, transform))
    }
    const children = node.children.map(child => {
      if (!has_debug(child.fragment)) return child
      const fragment = visit(child.fragment, placement_transform(transform, child))
      return freeze_owned({ ...child, fragment })
    })
    const { debug, ...source } = node
    // Root handlers belong on the wrapper that includes the overlay.
    const result = { ...source, children: freeze_owned(children) }
    return node === fragment ? freeze_owned(result) : derived_fragment(node, result)
  }

  const source = visit(fragment, identity)
  const overlay = make_fragment({ name: 'DebugOverlay', size: fragment.size, draw: outlines })
  const offset = make_point()
  // Keep all source clips on the artwork branch. The overlay is its final
  // sibling, so only the renderer's viewport clips it. Retain measured bounds.
  const { debug, source_key, clip, clip_path, draw, children, ...metadata } = fragment
  return derived_fragment(fragment, { ...metadata, draw: freeze_owned([]), children: freeze_owned([
    freeze_owned({ fragment: source, offset }), freeze_owned({ fragment: overlay, offset }),
  ]) })
}

// Export backends can use this entry point without loading layout or fonts.
export { prepare_render, transform_path }
export { content_bounds } from './fragment'
export { FragmentCache } from './fragment_cache'
export { FragmentEncoder, FragmentDecoder, type FragmentUpdate } from './fragment_stream'
export { glyph_run, type GlyphRun } from './drawing'
export { DEFAULT_OUTPUT_PRECISION, output_number_formatter } from './output_number'
export type { OutputPrecision } from './output_number'

export { path_data } from './path'
export { rect_path, svg_font_family } from './svg_geometry'
