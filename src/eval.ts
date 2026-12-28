import { freeze_owned } from './lib/immutable'
// The existing parser depends only on Acorn and source-error helpers, not layout.
import { component, runJSX, runPrelude } from './lib/parse'
import { Element, define_element, define_component, element_children } from './engine/element'
import { prefix_split, prefix_join } from './lib/props'
import { Page } from './elems/page'
import { Document } from './document'
import { Program, Store } from './state'
import { PngImage } from './elems/image'
import { Rect, RoundedRect, Square, Circle, Ellipse, Path, Dot } from './elems/shapes'
import { Box, Frame } from './elems/box'
import { HStack, VStack, Spacer } from './elems/stack'
import { Grid } from './elems/grid'
import { Group } from './elems/group'
import { Text, Span } from './elems/text'
import { move_to, line_to, quad_to, curve_to, close_path } from './engine/path'
import { em, px } from './engine/units'
import { available, exact, natural, make_request, finish_size, shape_size } from './engine/layout'
import { make_size, make_point, make_rect } from './engine/geometry'
import { make_fragment, place_fragment } from './engine/fragment'
import { draw_rect } from './engine/drawing'
import { THEMES, theme_color } from './engine/theme'
import * as constants from './lib/constants'
import * as math from './lib/math'
import * as arrays from './lib/arrays'
import * as vectors from './lib/vectors'
import { interp, palette } from './lib/colors'
import { RNG } from './lib/random'
import { Graph, GraphGroup, graph_children } from './elems/graph'
import { TransformBox, Rotate, Attach } from './elems/placement'
import { Line, HLine, VLine, UnitLine, Polygon, Triangle, Polyline, Spline, RoundedLine,
  Segments, Arc, Fill, HFill, VFill, Arrow, ArrowHead, Ray, Points } from './elems/marks'
import { Bar, VBar, HBar, Bars, VBars, HBars } from './elems/bars'
import { Axis, HAxis, VAxis, Scale, HScale, VScale, Label, HLabel, VLabel,
  Labels, HLabels, VLabels, Mesh, HMesh, VMesh, Mesh2D } from './elems/axis'
import { Plot, BarPlot, Legend, LegendItem, OuterLabel } from './elems/plot'
import { TextStack, TextRow, TextCol, TextGrid, TextBox, TextFrame, TextFigure, TitleBox, TitleFrame, Bullets, Slide } from './elems/document'
import { SymLine, SymSpline, SymArrow, SymPoly, SymPoints, SymFill, Field, SymField } from './elems/symbolic'
import { sample_curve, sample_points } from './lib/sampling'
import { linear_ticks, format_tick } from './lib/ticks'
import { timestamp, time_range, time_ticks, format_time } from './lib/time'
import { spline1d, spline2d } from './lib/curves'
import { infer_coordinates, data_bounds, point_bounds, merge_bounds, map_point, unmap_point, coordinate_point } from './engine/coordinates'
import { Projection } from './engine/projection'
import { polar_projection, log_projection, isometric_projection, orthographic_projection, perspective_projection } from './lib/projections'
import { read_coordinate, copy_coordinate } from './engine/coordinate'

type EvaluateOptions = Readonly<{ scope?: Readonly<Record<string, unknown>>; name?: string; seed?: number; invalidate?: () => void }>

function evaluation_scope({ scope, seed }: EvaluateOptions, defaults: EvaluateOptions): Record<string, unknown> {
  const rng = new RNG(seed ?? defaults.seed)
  return {
    ...constants, ...math, ...arrays, ...vectors, interp, palette, RNG, THEMES, theme_color,
    setSeed: (seed: number) => { rng.setSeed(seed); },
    random: rng.random, uniform: rng.uniform, normal: rng.normal, integer: rng.integer,
    Document, Page, PngImage, Box, Frame, HStack, VStack, Spacer, Grid, Group, Rect, RoundedRect, Square, Circle, Ellipse,
    Path, Dot, Text, Span,
    Graph, GraphGroup, Plot, BarPlot, Legend, LegendItem, OuterLabel, TransformBox, Rotate, Attach,
    Line, HLine, VLine, UnitLine, Polygon, Triangle, Polyline, Spline, RoundedLine,
    Segments, Arc, Fill, HFill, VFill, Arrow, ArrowHead, Ray, Points,
    Bar, VBar, HBar, Bars, VBars, HBars, Axis, HAxis, VAxis, Scale, HScale, VScale,
    Label, HLabel, VLabel, Labels, HLabels, VLabels, Mesh, HMesh, VMesh, Mesh2D,
    TextStack, TextRow, TextCol, TextGrid, TextBox, TextFrame, TextFigure, TitleBox, TitleFrame, Bullets, Slide,
    SymLine, SymSpline, SymArrow, SymPoly, SymPoints, SymFill, Field, SymField,
    sample_curve, sample_points, linear_ticks, format_tick, spline1d, spline2d,
    timestamp, time_range, time_ticks, format_time,
    move_to, line_to, quad_to, curve_to, close_path,
    em, px, Element, define_element, define_component, element_children, prefix_split, prefix_join,
    infer_coordinates, data_bounds, point_bounds, merge_bounds, map_point, unmap_point, coordinate_point,
    Projection, read_coordinate, copy_coordinate, graph_children,
    polar_projection, log_projection, isometric_projection, orthographic_projection, perspective_projection,
    available, exact, natural, make_request, finish_size, shape_size,
    make_size, make_point, make_rect, make_fragment, place_fragment, draw_rect,
    ...defaults.scope, ...scope,
  }
}

// Share state and helpers across one host's module graph.
function module_scope(options: EvaluateOptions = {}) {
  const store = new Store(options.invalidate)
  const scope = {
    __COMPONENT__: component, state: store.state, params: store.params,
    ...evaluation_scope(options, {}),
  }
  return { scope, store }
}

/** Reusable evaluation bindings and defaults; each call has its own locals and random stream. */
class Evaluator {
  readonly scope: Readonly<Record<string, unknown>>
  readonly name?: string
  readonly seed?: number
  readonly invalidate?: () => void

  constructor({ scope = {}, name, seed, invalidate }: EvaluateOptions = {}) {
    // Snapshot the bindings, retaining the identity of supplied objects and closures.
    this.scope = freeze_owned({ ...scope })
    this.name = name
    this.seed = seed
    this.invalidate = invalidate
  }

  /** A returned render function owns one set of cells for its lifetime. */
  evaluate(code: string, options: EvaluateOptions = {}): any {
    const store = new Store(options.invalidate ?? this.invalidate)
    const scope = { state: store.state, params: store.params, ...evaluation_scope(options, this) }
    const value = runJSX(code, scope, false, options.name ?? this.name ?? 'gum.jsx')
    return typeof value === 'function' ? new Program(value, store) : value
  }

  /** Return top-level bindings for explicit reuse in later evaluations. */
  evaluate_prelude(code: string, options: EvaluateOptions = {}): Record<string, unknown> {
    return runPrelude(code, evaluation_scope(options, this), false, options.name ?? this.name ?? 'prelude.jsx')
  }
}

const default_evaluator = new Evaluator()

/** Evaluate once with core bindings and per-call options. */
function evaluate(code: string, options: EvaluateOptions = {}): any {
  return default_evaluator.evaluate(code, options)
}

/** Evaluate shared declarations once and return their bindings for later evaluations. */
function evaluate_prelude(code: string, options: EvaluateOptions = {}): Record<string, unknown> {
  return default_evaluator.evaluate_prelude(code, options)
}

export { Evaluator, evaluate, evaluate_prelude, module_scope }
export type { EvaluateOptions }
