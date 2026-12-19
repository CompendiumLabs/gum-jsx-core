import assert from 'node:assert/strict'
import {
  Bars, Circle, LayoutPass, Points, Polyline, Rect, Text, create_picker, draw_path, exact,
  make_fragment, make_rect, make_request, place_fragment, px, render_svg, with_hit,
} from '../src/index'

const pass = new LayoutPass()
const size = { width: 100, height: 100 }
const fixed = make_request({ width: exact(100), height: exact(100) })

const tests: Record<string, () => void> = {
  'opt-in hits follow paint order, dispatch one handler and leave static output unchanged'() {
    const log: string[] = []
    const props = { fill: 'red', width: px(20) }
    const shape = new Circle({ ...props, hit_id: 'front', click: hit => log.push(hit.id!),
      hover: () => log.push('hover'), enter: () => log.push('enter'), leave: () => log.push('leave') })
    assert.equal(shape.props.click, undefined)
    const circle = pass.layout(shape)
    assert.equal(render_svg(circle), render_svg(pass.layout(new Circle(props))))
    const back = pass.layout(new Rect({ hit_id: 'back', click: () => log.push('back') }), fixed)
    const page = make_fragment({ size, children: [place_fragment(back), place_fragment(circle),
      place_fragment(with_hit(circle, { id: 'manual' }))] })
    const picker = create_picker(page)
    assert.deepEqual(picker.hits([10, 10]).map(h => h.id), ['manual', 'front', 'back'])
    assert.deepEqual(log, [])
    picker.click([10, 10])
    picker.click([1, 1])
    picker.move([10, 10])
    picker.update(page)
    picker.move([11, 11])
    picker.move(null)
    picker.move(null)
    assert.deepEqual(log, ['front', 'back', 'enter', 'hover', 'hover', 'leave'])
    assert.throws(() => picker.hits([1, 2], -1))
  },
  'clipping and inverse transforms apply to each placement including padded hits'() {
    const leaf = pass.layout(new Rect({ width: px(10), height: px(10), hit_id: 'tile' }))
    const group = make_fragment({ size, children: [
      place_fragment(leaf, [30, 5], [0, 2, -2, 0, 0, 0]),
      place_fragment(leaf, [50, 5]),
      place_fragment(leaf, [60, 5], [0, 0, 0, 0, 0, 0]),
    ], clip: make_rect(0, 0, 90, 20), clip_path: [
      { kind: 'M', x: 15, y: 0 }, { kind: 'L', x: 80, y: 0 },
      { kind: 'L', x: 80, y: 40 }, { kind: 'L', x: 15, y: 40 }, { kind: 'Z' },
    ] })
    const picker = create_picker(make_fragment({ size, children: [place_fragment(group, [1, 3])] }))
    assert.ok(!picker.interactive)
    const [hit] = picker.hits([25, 12])
    assert.deepEqual(hit.local, { x: 2, y: 3 })
    assert.equal(hit.placement, group.children[0])
    assert.equal(picker.hits([55, 12])[0].placement, group.children[1])
    assert.equal(picker.hits([13, 12], 10).length, 0)
    assert.equal(picker.hits([23, 26], 10).length, 0)
    assert.equal(picker.hits([33, 12], 2)[0].distance, 2)
    assert.equal(picker.hits([61, 8]).length, 1)
  },
  'batches preserve source indices and gaps between markers are empty'() {
    let index = -1
    const points = pass.layout(new Points({ points: [[0.1, 0.5], null, [0.9, 0.5]],
      point_size: px(10), click: hit => { index = hit.index } }), fixed)
    const picker = create_picker(points)
    assert.equal(picker.click([50, 50]), undefined)
    assert.deepEqual(picker.click([90, 50])?.local, { x: 5, y: 5 })
    assert.equal(index, 2)
    picker.update(pass.layout(new Bars({ positions: [0.2, 0.5, 0.8], values: [0.4, NaN, 0.9],
      bar_width: 0.2, click: hit => { index = hit.index } }), fixed))
    picker.click([20, 20])
    assert.equal(index, 0)
    assert.equal(picker.click([50, 5]), undefined)
    picker.click([80, 20])
    assert.equal(index, 2)
  },
  'a cached text label can be rebound per placement without changing its glyphs'() {
    const label = pass.layout(new Text({ children: 'A B', hit_id: 'name' }))
    const { width, height } = label.size
    const point = { x: width / 2, y: height / 2 }
    assert.equal(create_picker(label).hits(point)[0].id, 'name')
    let count = 0
    const bound = with_hit(label, { index: 4, area: 'bounds', click: () => count++ })
    assert.equal(bound.children, label.children)
    assert.equal(create_picker(bound).click(point)?.index, 4)
    assert.equal(count, 1)
    assert.equal(create_picker(label).click(point), undefined)
  },
  'a dense point index returns all overlapping centers within a page tolerance'() {
    const points = Array.from({ length: 20 }, (_, i) => [i / 20, 0.5] as const)
    const page = pass.layout(new Points({ points, point_size: px(20), hit_id: 'ports', hit_area: 'center' }), fixed)
    const picker = create_picker(page)
    assert.deepEqual(picker.hits([50, 50]).map(h => h.index), [10])
    assert.deepEqual(picker.hits([50, 50], 6).map(h => h.index), [11, 10, 9])
  },
  'stroke tests follow curves and dash gaps without connecting separate runs'() {
    const route = pass.layout(new Polyline({ points: [[0, 0.5], [1, 0.5]], hit_padding: px(3),
      hit_id: 'route', stroke_width: px(2), stroke_dasharray: [px(2), px(10)] }), fixed)
    const picker = create_picker(route)
    assert.equal(picker.hits([7, 54])[0].distance, 4)
    assert.equal(picker.hits([7, 54.1]).length, 0)
    const path = draw_path([
      { kind: 'M', x: 0, y: 0 }, { kind: 'Q', x1: 20, y1: 80, x: 40, y: 0 },
      { kind: 'M', x: 60, y: 0 }, { kind: 'C', x1: 60, y1: 80, x2: 100, y2: 80, x: 100, y: 0 },
    ], { stroke: 'black', stroke_width: 1, fill: 'none' })
    picker.update(make_fragment({ size, draw: [path], hit: { id: 'curve' } }))
    for (const x of [20, 50, 80]) assert.equal(picker.hits([x, 0]).length, 0)
    assert.equal(picker.hits([20, 40])[0].id, 'curve')
    assert.equal(picker.hits([80, 60])[0].id, 'curve')
  },
}
for (const [name, test] of Object.entries(tests)) { test(); console.log(`ok - ${name}`) }
