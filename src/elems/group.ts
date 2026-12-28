import { layout_content, resolve_alignment } from '../lib/composition'
import type { AlignmentValue } from '../lib/composition'
import { Element, element_children } from '../engine/element'
import type { Child, ElementProps } from '../engine/element'
import { make_fragment, place_fragment } from '../engine/fragment'
import type { Placement } from '../engine/fragment'
import { make_insets, make_point, make_rect, make_size } from '../engine/geometry'
import { coordinate_point } from '../engine/coordinates'
import type { Coordinates } from '../engine/coordinates'
import type { Point, Rect, Size } from '../engine/geometry'
import type { CoordinatePosition } from '../engine/coordinate'
import { available, make_request, shape_size } from '../engine/layout'
import type { LayoutRequest } from '../engine/layout'
import type { LayoutQuery } from '../engine/pass'
import { child_measure } from '../engine/pass'

type AnchorValue = Exclude<AlignmentValue, 'stretch' | 'fill'>
type Anchor = AnchorValue | Readonly<{ x?: AnchorValue; y?: AnchorValue }>
  | readonly [x: AnchorValue, y: AnchorValue]
type PositionSpec = Readonly<{
  primary?: boolean
  pos?: CoordinatePosition
  anchor?: Anchor
  interactive_only?: boolean
}>
type GroupProps = ElementProps & Readonly<{ clip?: boolean }>
type LayerFrame = Readonly<{ content: Rect; placement?: Placement }>

// Without a primary child the canvas needs finite offers or explicit sizing.
// A preferred aspect can derive one missing axis.
function group_size(query: LayoutQuery) {
  const missing = (['width', 'height'] as const).filter(axis => query.request[axis].kind === 'natural')
  if (missing.length && (missing.length === 2 || query.sizing.aspect === undefined)) {
    throw new TypeError(`Group needs a finite ${missing.join(' and ')}; provide dimensions or an offer, `
      + 'one dimension and aspect, or a primary child')
  }
  return shape_size(query.request, query.sizing)
}

// Dedicated controls are absent from static layouts, including their ink.
function positioned_children(children: Child, query: LayoutQuery) {
  const elements = element_children(children)
  if (!elements.some(item => item.props.interactive_only)) return elements
  return query.resource<boolean>('interactive', false) ? elements : elements.filter(item => !item.props.interactive_only)
}

// Resolve positions within the canvas, then translate both the placement
// and its draggable anchor into the parent's coordinate system.
function position_child(element: Element, query: LayoutQuery, size: Size,
  request: LayoutRequest, index: number, coordinates?: Coordinates, origin?: Point) {
  const { pos, anchor = pos === undefined ? 'start' : 'center' } = element.props
  const measure = child_measure(element, query, index, size)
  const { path } = measure
  const align = resolve_alignment(anchor, `${path}.anchor`)
  if (typeof align.x !== 'number' || typeof align.y !== 'number') {
    throw new TypeError(`${path}.anchor selects a point; use width and height to size the child`)
  }

  const local = pos === undefined ? make_point()
    : coordinate_point(pos, size, measure, coordinates, 'pos')
  if (!local) return place_fragment(make_fragment({ size: { width: 0, height: 0 } }))
  const point = origin ? make_point(origin.x + local.x, origin.y + local.y) : local
  const fragment = query.child(element, request, size, index, coordinates ? { coordinates } : undefined)
  const offset = make_point(point.x - fragment.size.width * align.x,
    point.y - fragment.size.height * align.y)
  const placed = place_fragment(fragment, offset)
  return pos === undefined ? placed : { ...placed, position: point }
}

// Measure one child, then offer the resulting content rectangle to its siblings.
// Group alone can establish a canvas without choosing a primary.
function layout_layers<T extends LayerFrame>(source: Child, query: LayoutQuery,
  measure: (child: Element | undefined, index: number) => T, fallback: 'first' | 'none' = 'first') {
  const elements = positioned_children(source, query)
  let primary = -1
  for (let i = 0; i < elements.length; i++) {
    if (!elements[i].props.primary) continue
    if (primary !== -1) throw new TypeError('Expected at most one primary child')
    primary = i
  }
  if (primary === -1 && fallback === 'first') primary = 0

  const { placement, ...frame } = measure(elements[primary], primary)
  if (!elements.length || (placement && elements.length === 1)) {
    return { ...frame, children: placement ? [placement] : [] }
  }

  // Keep the primary in paint order and reuse its completed placement.
  const { content } = frame
  const size = make_size(content.width, content.height)
  const request = make_request({ width: available(size.width), height: available(size.height) })
  const origin = content.x || content.y ? content : undefined
  const children = elements.map((element, index) => index === primary && placement
    ? placement : position_child(element, query, size, request, index, undefined, origin))
  return { ...frame, children }
}

class Group extends Element<GroupProps> {
  static layout(props: GroupProps, query: LayoutQuery) {
    const { size, children, guides } = layout_layers(props.children, query, (child, index) => {
      if (child) return layout_content(child, query, make_insets(), 'start', index)
      const size = group_size(query)
      return { size, content: make_rect(0, 0, size.width, size.height), guides: {} }
    }, 'none')
    const clip = props.clip ? make_rect(0, 0, size.width, size.height) : undefined
    return make_fragment({ size, children, guides, clip, canvas: {} })
  }
}

export { Group, group_size, position_child, positioned_children, layout_layers }
export type { GroupProps, PositionSpec, Anchor, AnchorValue }
