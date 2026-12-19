import type { Fragment } from './fragment'
import type { Point, Rect, Transform } from './geometry'
import { inside_clip, intersect_rects, make_point, transform_rect, untransform_point } from './geometry'
import { inside_path, path_bounds } from './path'

type ClipFrame = Pick<Fragment, 'clip' | 'clip_path'> & { matrix: Transform }

// Bound the hit area in page space. A clip can hide the canvas origin
// while leaving most of the canvas available for dragging.
function visible_bounds(area: Rect, transform: Transform, clips: ClipFrame[]): Rect | null {
  const origin = make_point()
  let bounds = transform_rect(area, origin, transform)
  for (const { clip, clip_path, matrix } of clips) {
    if (clip) bounds = intersect_rects(bounds, transform_rect(clip, origin, matrix)!)
    if (clip_path) {
      const rect = path_bounds(clip_path)
      if (!rect) return null
      bounds = intersect_rects(bounds, transform_rect(rect, origin, matrix)!)
    }
  }
  return bounds
}

// Test each clip in its own frame. Use an exact local anchor when available.
function visible(point: Point, clips: ClipFrame[], frame?: Transform, anchor?: Point) {
  return clips.every(({ clip, clip_path, matrix }) => {
    const local = matrix === frame && anchor ? anchor : untransform_point(point, matrix)!
    return (!clip || inside_clip(local, clip)) && (!clip_path || inside_path(local, clip_path))
  })
}

export { visible_bounds, visible }
export type { ClipFrame }
