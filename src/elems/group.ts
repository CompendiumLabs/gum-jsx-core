import { layout_content, resolve_alignment } from '../lib/composition'
import type { AlignmentValue } from '../lib/composition'
import { Element, element_children } from '../engine/element'
import type { Child, ElementProps } from '../engine/element'
import { make_fragment, place_fragment } from '../engine/fragment'
import { make_insets, make_point, make_rect } from '../engine/geometry'
import { coordinate_point } from '../engine/coordinates'
import type { Coordinates } from '../engine/coordinates'
import type { Size } from '../engine/geometry'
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

// Measure the primary as ordinary content, keeping its original child index.
function layout_primary(elements: readonly Element[], query: LayoutQuery) {
  let index = -1
  for (let i = 0; i < elements.length; i++) {
    if (!elements[i].props.primary) continue
    if (index !== -1) throw new TypeError('Group accepts at most one primary child')
    index = i
  }
  if (index !== -1) return layout_content(elements[index], query, make_insets(), 'start', index)
}

// Dedicated controls are absent from static layouts, including their ink.
function positioned_children(children: Child, query: LayoutQuery) {
  const elements = element_children(children)
  if (!elements.some(item => item.props.interactive_only)) return elements
  return query.resource<boolean>('interactive', false) ? elements : elements.filter(item => !item.props.interactive_only)
}

// Group and Graph share placement. Only Graph supplies a data coordinate
// system. Capture the resolved position before subtracting the child's anchor.
function position_child(element: Element, query: LayoutQuery, size: Size,
  request: LayoutRequest, index: number, coordinates?: Coordinates) {
  const { pos, anchor = pos === undefined ? 'start' : 'center' } = element.props
  const measure = child_measure(element, query, index, size)
  const { path } = measure
  const align = resolve_alignment(anchor, `${path}.anchor`)
  if (typeof align.x !== 'number' || typeof align.y !== 'number') {
    throw new TypeError(`${path}.anchor selects a point; use width and height to size the child`)
  }

  const point = pos === undefined ? make_point()
    : coordinate_point(pos, size, measure, coordinates, 'pos')
  if (!point) return place_fragment(make_fragment({ size: { width: 0, height: 0 } }))
  const fragment = query.child(element, request, size, index, coordinates ? { coordinates } : undefined)
  const offset = make_point(point.x - fragment.size.width * align.x,
    point.y - fragment.size.height * align.y)
  const placed = place_fragment(fragment, offset)
  return pos === undefined ? placed : { ...placed, position: point }
}

class Group extends Element<GroupProps> {
  static layout(props: GroupProps, query: LayoutQuery) {
    const elements = positioned_children(props.children, query)
    const primary = layout_primary(elements, query)
    const size = primary?.size ?? group_size(query)
    const request = make_request({ width: available(size.width), height: available(size.height) })

    // Paint in source order, reusing the primary placement between its siblings.
    const children = elements.map((element, index) => element.props.primary && primary?.placement
      ? primary.placement : position_child(element, query, size, request, index))
    const clip = props.clip ? make_rect(0, 0, size.width, size.height) : undefined
    return make_fragment({ size, children, guides: primary?.guides, clip, canvas: {} })
  }
}

export { Group, group_size, position_child, positioned_children }
export type { GroupProps, PositionSpec, Anchor, AnchorValue }
