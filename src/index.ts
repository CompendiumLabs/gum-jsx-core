export { nonnegative } from './lib/checks'
export { DEFAULTS } from './engine/defaults'
export { FREEZE_ENABLED, freeze_owned } from './lib/immutable'
export { THEMES, resolve_theme, theme_color } from './engine/theme'
export type { ThemeName, ThemePalette } from './engine/theme'
export {
  sans, mono, light, regular, bold,
  none, black, white, gray, blue, red, green, yellow, purple, lightgray, darkgray, slate,
  e, pi, tau, phi, r2d, d2r,
} from './lib/constants'
export * from './lib/math'
export * from './lib/arrays'
export * from './lib/vectors'
export * from './lib/random'
export { interp, palette } from './lib/colors'
export {
  em, px, make_measure, normalize_length, measure_length, resolve_length,
  resolve_font_size, resolve_line_height, UnresolvedLengthError,
} from './engine/units'
export type {
  UnitLength, LengthString, Length, NormalizedLength, ReferenceBox, LengthContext,
} from './engine/units'
export {
  make_size, make_point, make_rect, make_clip, make_insets, add_insets, resolve_insets,
  deflate_size, inflate_size, bounds_overflow, read_point,
  placement_transform, transform_point, untransform_point,
} from './engine/geometry'
export type { Point, PointValue, Size, Rect as PixelRect, CornerRadii, RectRadii, RectRadiiValue,
  Clip as ClipShape, Insets, InsetSpec } from './engine/geometry'
export {
  natural, available, exact, make_request, deflate_request,
  resolve_sizing, prepare_request, finish_size, shape_size,
} from './engine/layout'
export type {
  AxisRequest, LayoutRequest, SizeMode, SizeSpec, AxisSizing, Sizing,
} from './engine/layout'
export { union_rects, intersect_rects, make_transform, transform_rect } from './engine/geometry'
export {
  make_fragment, with_hit, bind_hits, place_fragment, content_bounds, outset_bounds, transform_guides, frame_connection,
} from './engine/fragment'
export type { Transform, Guides, Connection, Fragment, Placement, FragmentSpec } from './engine/fragment'
export { draw_rect, draw_ellipse, draw_path, draw_image, draw_text, drawing_ink } from './engine/drawing'
export type { Paint, Drawing, RectDraw, EllipseDraw, PathDraw, ImageDraw, TextDraw, TextFont } from './engine/drawing'
export { move_to, line_to, quad_to, curve_to, close_path, transform_path } from './engine/path'
export type { PathCommand, PathSegment } from './engine/path'
export { resolve_style, resolve_paint } from './engine/style'
export type { Style, StyleSpec, FontStyle, FontWeight, LineCap, LineJoin } from './engine/style'
export { Fonts, FontNotLoadedError, MissingGlyphError, EMOJI_FAMILY } from './engine/fonts'
export type { FontProvider, MeasuredFont, GlyphShape, FontGlyph, FontSubset, LiveCluster, FontOptions, FontData, FontSource } from './engine/fonts'
export { Element, define_element, define_component, element_children, content_child } from './engine/element'
export type { Child, ElementProps, ElementType, LayoutMethod, ElementOptions } from './engine/element'
export { prefix_split, prefix_join, scope_props, merge_scoped } from './lib/props'
export type { Prefixed } from './lib/props'
export { LayoutPass, LayoutError, child_measure } from './engine/pass'
export type { LayoutQuery, LayoutContext, Resource } from './engine/pass'
export type { FitSpec } from './engine/fitting'
export { copy_math_context, copy_math_metrics } from './engine/math'
export type { MathSizeStyle, MathStyle, MathClass, MathContext, MathMetrics } from './engine/math'
export { Page } from './elems/page'
export type { PageProps } from './elems/page'
export { Document } from './document'
export type { DocumentProps } from './document'
export { Program } from './state'
export { create_picker } from './picker'
export type { Picker, Press } from './picker'
export { HitRef } from './engine/target'
export type { Hit, HitBindings, Drag, PointerInput, PointerEvent, HitArea, HitHandler, HitProps, HitSpec, HitTarget } from './engine/target'
export type { State, Parameter, ParameterValues } from './state'
export { PngImage } from './elems/image'
export type { PngImageProps } from './elems/image'
export { png_size } from './lib/png'
export { Rect, RoundedRect, Square, Circle, Ellipse, Path, Dot } from './elems/shapes'
export type { Position, PositionValue, Radius, RadiusSides, RectRadius, RectProps, CircleProps, EllipseProps,
  PathProps } from './elems/shapes'
export { Text, Span } from './elems/text'
export type { TextProps, TextOptions, SpanProps } from './elems/text'
export { Box, Frame, box_layout } from './elems/box'
export type { BoxProps } from './elems/box'
export { HStack, VStack, Spacer } from './elems/stack'
export type { StackProps, StackAlign, StackJustify } from './elems/stack'
export { Grid } from './elems/grid'
export type { GridProps, GridTrack } from './elems/grid'
export { Group, positioned_children } from './elems/group'
export type { GroupProps, PositionSpec, Anchor, Anchor as AnchorSpec, AnchorValue } from './elems/group'
export { distribute_flex } from './lib/flex'
export type { FlexSpec, FlexItem } from './lib/flex'
export { resolve_alignment, align_offset, definite_reference, layout_content, fit_scale } from './lib/composition'
export type { AlignmentValue, Alignment, ResolvedAlignment, FitMode } from './lib/composition'
export { render_svg } from './svg'
export { prepare_render, FragmentCache, FragmentEncoder, FragmentDecoder, type FragmentUpdate } from './engine/output'
export type { SvgOptions } from './svg'
export { DEFAULT_OUTPUT_PRECISION, output_number_formatter } from './engine/output_number'
export type { OutputPrecision } from './engine/output_number'
export { make_viewport, layout_document, layout_element, render_element } from './render'
export type {
  ViewportOptions, LayoutElementOptions, RenderElementOptions, LayoutElementResult, RenderElementResult,
  DocumentLayoutResult, DocumentRenderResult,
  TextRenderMode,
} from './render'
export { inspect_fragment } from './inspect'
export type { InspectOptions } from './inspect'
export { Evaluator, evaluate, evaluate_prelude, module_scope } from './eval'
export { compile_module } from './lib/parse'
export type { EvaluateOptions } from './eval'
export { Graph, GraphGroup, graph_size, graph_children, graph_child } from './elems/graph'
export type { GraphProps, GraphGroupProps } from './elems/graph'
export { copy_limit, copy_coordinates, point_bounds, merge_bounds, data_bounds,
  infer_coordinates, map_axis, map_point, unmap_point, coordinate_length, coordinate_point } from './engine/coordinates'
export type { Limit, DataBounds, Coordinates, CoordinateSpec, GeometrySpace } from './engine/coordinates'
export { read_coordinate, copy_coordinate } from './engine/coordinate'
export type { Coordinate, CoordinateValue, CoordinatePosition } from './engine/coordinate'
export { Projection } from './engine/projection'
export type { ProjectionFunction } from './engine/projection'
export { polar_projection, log_projection, isometric_projection, orthographic_projection, perspective_projection } from './lib/projections'
export type { PolarProjectionOptions, LogProjectionOptions, Point3,
  OrthographicProjectionOptions, PerspectiveProjectionOptions } from './lib/projections'
export { TransformBox, Rotate, Attach } from './elems/placement'
export type { Side, TransformBoxProps, RotateProps, AttachProps } from './elems/placement'
export { Line, HLine, VLine, UnitLine, Polygon, Triangle, Polyline, Spline, RoundedLine,
  Segments, Arc, Fill, HFill, VFill, Arrow, ArrowHead, Ray, Points,
  arrow_draw, arrow_head_options, head_scope, resolve_arrow_head } from './elems/marks'
export type { LineProps, HLineProps, VLineProps, PolygonProps, MarkProps, PolylineProps,
  SplineProps, RoundedLineProps, SegmentsProps, ArcProps, FillProps, ArrowProps, ArrowBarbSide,
  ArrowHeadOptions, ArrowHeadStyle, ArrowHeadProps, RayProps, PointSize, PointsProps } from './elems/marks'
export { spline_path, rounded_path, arc_path, spline1d, spline2d } from './lib/curves'
export { arrow_barb } from './lib/arrows'
export { Bar, VBar, HBar, Bars, VBars, HBars } from './elems/bars'
export type { PerBar, BarStyle, BarProps, BarsProps } from './elems/bars'
export { HAxis, VAxis, Scale, HScale, VScale, Label, HLabel, VLabel,
  Labels, HLabels, VLabels, Mesh, HMesh, VMesh, Mesh2D } from './elems/axis'
export type { Tick, TickSpec, TickSide, AxisProps, LabelProps, MeshProps, Mesh2DProps } from './elems/axis'
export { Plot, BarPlot, Legend, LegendItem, OuterLabel } from './elems/plot'
export type { PlotProps, BarPlotProps, LegendProps, LegendItemProps, LegendEntry, OuterLabelProps } from './elems/plot'
export { linear_ticks, format_tick } from './lib/ticks'
export { timestamp, time_range, time_ticks, format_time } from './lib/time'
export type { TimeValue, TimeUnit, TimeLimit } from './lib/time'
export { TextStack, TextRow, TextCol, TextGrid, TextBox, TextFrame, TextFigure, TitleBox, TitleFrame, Bullets, Slide, text_element } from './elems/document'
export type { TextStackProps, TextBoxProps, TextFigureProps, TitleBoxProps, TitleFrameProps, TitleFrameTitleStyle, BulletsProps, SlideProps } from './elems/document'
export { sample_curve, sample_points } from './lib/sampling'
export type { ScalarFunction, SampleProps, Sample } from './lib/sampling'
export { SymLine, SymSpline, SymArrow, SymPoly, SymPoints, SymFill, Field, SymField } from './elems/symbolic'
export type { SymLineProps, SymSplineProps, SymArrowProps, SymPointsProps, SymFillProps,
  VectorSample, VectorSampleValue, FieldProps, SymFieldProps } from './elems/symbolic'
import { Axis as AxisElement } from './elems/axis'
import type { Axis as LayoutAxis } from './engine/layout'

// Preserve the axis metadata type alongside the element value.
export const Axis = AxisElement
export type Axis = LayoutAxis
export type { LayoutAxis }
