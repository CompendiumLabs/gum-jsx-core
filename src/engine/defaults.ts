import { freeze_owned } from '../lib/immutable'
import { black } from '../lib/constants'

// Central defaults: sizes in pixels, text lengths in em, corner radius as a fraction.
const DEFAULTS = freeze_owned({
  font_size: 16,
  font_family: 'IBM Plex Sans',
  font_weight: 400,
  color: black,
  line_height: 1.2,
  halo_color: 'none',
  halo_width: 0.08,
  tab_size: 4,
  shape_height: 16,
  head_size: 9,
  rounded_radius: 0.125,
  stroke_width: 1,
  stroke_miterlimit: 4,
  fill: 'none',
  stroke: black,
})

export { DEFAULTS }
