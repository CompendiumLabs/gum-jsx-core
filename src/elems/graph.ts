import { canvas_props, drag_frame, group_size, position_child, positioned_children } from './group'
import type { GroupProps } from './group'
import { infer_coordinates } from '../engine/coordinates'
import type { Coordinates, CoordinateSpec } from '../engine/coordinates'
import { Element } from '../engine/element'
import type { ElementProps } from '../engine/element'
import { make_fragment } from '../engine/fragment'
import { make_rect } from '../engine/geometry'
import type { Size } from '../engine/geometry'
import { available, make_request, shape_size } from '../engine/layout'
import type { LayoutQuery } from '../engine/pass'
import { Projection } from '../engine/projection'
import type { ProjectionFunction } from '../engine/projection'

type GraphProps = GroupProps & CoordinateSpec & Readonly<{
  projection?: Projection | ProjectionFunction
}>
type GraphData = Omit<GraphProps, 'projection'> & Readonly<{ projection?: Projection }>
type GraphGroupProps = ElementProps & Readonly<{ clip?: boolean }>

const GRAPH_GROUP_OWNED = [
  'pos', 'anchor', 'handle',
  'width', 'height', 'min_width', 'max_width', 'min_height', 'max_height',
  'aspect', 'fit', 'fit_align',
] as const

// Graphs have a useful natural size, occupy offers, and derive an unoffered axis
// from aspect. Explicit exact dimensions still override that preferred ratio.
function graph_size(query: LayoutQuery, aspect = 1.5): Size {
  const { width, height } = query.request
  const request = width.kind === 'natural' && height.kind === 'natural'
    ? make_request({ width: available(480) }) : query.request
  const ratio = query.sizing.aspect ?? (width.kind === 'natural' || height.kind === 'natural' ? aspect : undefined)
  return shape_size(request, { ...query.sizing, aspect: ratio })
}

// Both graph marks and annotations get ordinary layout requests. Numeric pos
// locates annotations in data space; omitted positions stay at the local origin.
function graph_children(elements: readonly Element[], query: LayoutQuery, size: Size,
  coordinates: Coordinates) {
  return elements.map((element, index) => graph_child(element, query, size, coordinates, index))
}

// Network shares placement with Graph while choosing its own measurement order.
function graph_child(element: Element, query: LayoutQuery, size: Size,
  coordinates: Coordinates, index: number) {
  const request = make_request({ width: available(size.width), height: available(size.height) })
  return position_child(element, query, size, request, index, coordinates)
}

class Graph extends Element<GraphData, GraphProps> {
  static normalize({ projection, ...props }: GraphProps): GraphData {
    if (projection !== undefined && !props.coord && (!props.xlim || !props.ylim)) {
      throw new TypeError('Graph projection needs explicit xlim and ylim (or coord) in projected space')
    }
    return { ...canvas_props(props), ...(projection === undefined ? {} : {
      projection: projection instanceof Projection ? projection : new Projection(projection),
    }) }
  }
  static data_bounds() {
    return null
  }
  static layout(props: GraphData, query: LayoutQuery) {
    const size = graph_size(query)
    const coordinates = query.prepare('coordinates', () => ({
      ...infer_coordinates(props.children, props), ...(props.projection ? { projection: props.projection } : {}),
    }))
    const children = graph_children(positioned_children(props.children, query), query, size, coordinates)
    const area = make_rect(0, 0, size.width, size.height)
    return make_fragment({ size, children, content: area, clip: props.clip ? area : undefined,
      drag: drag_frame(props, coordinates) })
  }
}

// Group marks and positioned annotations while preserving the enclosing data coordinate frame.
class GraphGroup extends Element<GraphGroupProps> {
  static normalize(props: GraphGroupProps): GraphGroupProps {
    for (const key of GRAPH_GROUP_OWNED) {
      if (props[key] !== undefined) {
        throw new TypeError('GraphGroup shares its parent coordinate frame; size or position its children instead')
      }
    }
    return props
  }
  static layout(props: GraphGroupProps, query: LayoutQuery) {
    if (!query.coordinates) {
      throw new TypeError('GraphGroup requires a coordinate context such as Graph or Plot')
    }
    const size = group_size(query)
    const children = graph_children(positioned_children(props.children, query), query, size, query.coordinates)
    const area = make_rect(0, 0, size.width, size.height)
    return make_fragment({ size, children, content: area, clip: props.clip ? area : undefined })
  }
}

export { Graph, GraphGroup, graph_size, graph_children, graph_child }
export type { GraphProps, GraphGroupProps }
