import { FREEZE_ENABLED } from '../src/lib/immutable'
import assert from 'node:assert/strict'
import {
  Group, Graph, Plot, Rect, LayoutPass,
  define_element, make_fragment, shape_size, make_request,
  exact, px, em, evaluate,
} from '../src/index'
import type { Element, ElementProps, CoordinatePosition } from '../src/index'

const fixed = make_request({ width: exact(200), height: exact(100) })
const limits = { xlim: [-1, 1], ylim: [-1, 1] } as const
const box = { width: px(20), height: px(10), anchor: 'center' } as const
const layout = (element: Element) => new LayoutPass().layout(element, fixed)

const tests: Record<string, () => void> = {
  'positioned children default to center and unpositioned children retain the origin'() {
    const parents = [
      (child: Element) => new Group({ children: child }),
      (child: Element) => new Group({ children: [new Rect({ primary: true }), child] }),
      (child: Element) => new Graph({ ...limits, children: child }),
      (child: Element) => new Plot({ ...limits, children: child }),
    ]
    const size = { width: px(20), height: px(10) }
    const positions: CoordinatePosition[] = [[0.5, 0.5], { x: em(2), y: '50%' }, [0, 0], [px(0), px(0)]]
    for (const parent of parents) {
      for (const pos of positions) {
        assert.deepEqual(layout(parent(new Rect({ ...size, pos }))),
          layout(parent(new Rect({ ...size, pos, anchor: 'center' }))))
      }
      for (const props of [{}, { pos: undefined }]) {
        assert.deepEqual(layout(parent(new Rect({ ...size, ...props }))),
          layout(parent(new Rect({ ...size, ...props, anchor: 'start' }))))
      }
    }
    const offsets = (props: ElementProps) => layout(new Group({ children: new Rect({ ...size, ...props }) }))
      .children[0].offset
    assert.deepEqual(offsets({ pos: [0.5, 0.5] }), { x: 90, y: 45 })
    assert.deepEqual(offsets({ pos: [0.5, 0.5], anchor: 'start' }), { x: 100, y: 50 })
    assert.deepEqual(offsets({ pos: [0.5, 0.5], anchor: 0 }), { x: 100, y: 50 })
    assert.deepEqual(offsets({ pos: [0.5, 0.5], anchor: 'end' }), { x: 80, y: 40 })
    assert.deepEqual(offsets({ pos: [0.5, 0.5], anchor: { y: 'center' } }), { x: 100, y: 45 })
    assert.deepEqual(offsets({ anchor: 'center' }), { x: -10, y: -5 })
  },
  'tuple and record positions resolve local lengths and child fonts with or without a primary'() {
    const a = new Rect({ ...box, font_size: px(10), pos: [em(2), '50%'] })
    const b = new Rect({ ...box, font_size: px(10), pos: { x: em(2), y: '50%' } })
    for (const child of [a, b]) {
      const group = layout(new Group({ font_size: px(30), children: child }))
      const measured = layout(new Group({ font_size: px(30), children: [new Rect({ primary: true }), child] }))
      assert.deepEqual(group.children[0].offset, { x: 10, y: 45 })
      assert.deepEqual(measured.children[1].offset, group.children[0].offset)
      assert.deepEqual(group.children[0].fragment.size, { width: 20, height: 10 })
    }
  },
  'Graph distinguishes omitted positions from data zero and local zero'() {
    const size = { width: px(20), height: px(10) }
    const result = layout(new Graph({ ...limits, children: [
      new Rect(size), new Rect({ ...size, pos: undefined }), new Rect({ ...size, pos: [0, 0] }),
      new Rect({ ...size, pos: { x: 0, y: 0 } }), new Rect({ ...size, pos: [px(0), px(0)] }),
      new Rect({ ...size, pos: [0, px(0)] }),
    ] }))
    assert.deepEqual(result.children.map(child => child.offset), [
      { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 90, y: 45 },
      { x: 90, y: 45 }, { x: -10, y: -5 }, { x: 90, y: -5 },
    ])
  },
  'named annotations project whole positions and hidden annotations are not measured'() {
    let layouts = 0, projections = 0
    const Mark = define_element('PositionMark', (_, query) => {
      layouts++
      return make_fragment({ size: shape_size(query.request, query.sizing) })
    })
    const graph = new Graph({ ...limits, projection: ({ t, depth }) => {
      projections++
      return t < 0 ? null : { x: t + depth, y: t }
    }, children: [
      new Mark({ ...box }), new Mark({ ...box, pos: { t: 0, depth: 0.5 } }),
      new Mark({ ...box, pos: { t: -1, depth: 0 } }),
      new Mark({ ...box, pos: [px(20), px(30)] }),
    ] })
    const result = layout(graph)
    assert.equal(projections, 2)
    assert.equal(layouts, 3)
    assert.deepEqual(result.children[0].offset, { x: -10, y: -5 })
    assert.deepEqual(result.children[1].offset, { x: 140, y: 45 })
    assert.deepEqual(result.children[2].fragment.size, { width: 0, height: 0 })
    assert.deepEqual(result.children[3].offset, { x: 10, y: 25 })
  },
  'pos is an immutable source value and overrides defaults atomically'() {
    const input = { x: 0.25, y: 0.5 }, child = new Rect({ ...box, pos: input })
    input.x = 1
    assert.equal(Object.isFrozen(child.props.pos), FREEZE_ENABLED)
    assert.ok(!Object.isFrozen(input))
    assert.deepEqual(layout(new Group({ children: child })).children[0].offset, { x: 40, y: 45 })
    const Mark = define_element<ElementProps>('PositionDefault', (_, query) =>
      make_fragment({ size: shape_size(query.request, query.sizing) }), { pos: { x: 1, y: 2 } })
    const replaced = new Mark({ pos: { t: 3 } })
    assert.deepEqual(replaced.props.pos, { t: 3 })
    const jsx = evaluate(`
      const defaults = {pos: [0.25, 0.25], width: px(20), height: px(10)}
      return <Group><Rect {...defaults} pos={{x: 0.5, y: 0.75}} /></Group>
    `)
    assert.deepEqual(layout(jsx).children[0].offset, { x: 90, y: 70 })
  },
  'malformed Cartesian positions fail consistently instead of filling missing axes'() {
    for (const pos of [null, [], [1], [1, 2, 3], { x: 1 }, { x: px(1), y: undefined }]) {
      const child = new Rect({ pos: pos as unknown as CoordinatePosition })
      for (const parent of [
        new Group({ children: child }),
        new Group({ children: [new Rect({ primary: true }), child] }),
        new Graph({ ...limits, children: child }),
      ]) {
        assert.throws(() => layout(parent), /coordinate record|exactly x and y|both x and y|need x and y/)
      }
    }
    assert.throws(() => layout(new Graph({ ...limits, projection: point => point,
      children: new Rect({ pos: [1, px(0)] }) })), /numeric data coordinates/)
    assert.throws(() => layout(new Group({ children: new Rect({ pos: { t: 1 } }) })), /require a projection/)
  },
  'GraphGroup forwards data coordinates, limit inference, and styles to marks and annotations'() {
    const grouped = evaluate(`
      function Callout({ x, y, ...props }) {
        return (
          <GraphGroup {...props}>
            <Line from={[0, 0]} to={[x, y]} />
            <Rect pos={[x, y]} width={px(20)} height={px(10)} />
          </GraphGroup>
        )
      }
      return (
        <Graph>
          <Callout x={1} y={1} stroke={blue} />
          <Callout x={-1} y={-1} stroke={red} />
        </Graph>
      )
    `)
    const result = layout(grouped)
    assert.deepEqual(result.children[0].fragment.size, { width: 200, height: 100 })
    assert.deepEqual(result.children[0].fragment.children[1].offset, { x: 190, y: -5 })
    assert.deepEqual(result.children[1].fragment.children[1].offset, { x: -10, y: 95 })
    assert.equal(result.children[0].fragment.children[0].fragment.draw[0].stroke, '#1e88e5')
    assert.throws(() => layout(evaluate('<Group><GraphGroup /></Group>')), /coordinate context/)
    assert.throws(() => evaluate('<Graph><GraphGroup pos={[0, 0]} /></Graph>'), /parent coordinate frame/)
  },
}

for (const [name, test] of Object.entries(tests)) { test(); console.log(`ok - ${name}`); }
console.log(`${Object.keys(tests).length} position checks passed.`)

function position_types() {
  new Rect({ pos: [px(1), em(2)] })
  new Rect({ pos: { theta: 1, r: 2 } })
  // @ts-expect-error Local Cartesian positions require both components.
  new Rect({ pos: { x: px(1) } })
}
