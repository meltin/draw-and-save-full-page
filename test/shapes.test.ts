import { describe, expect, test, vi } from 'vitest'
import { arrowOutline, centerOf, constrain, shapePath, stretch, turn, turnedBounds } from '../src/shapes.ts'

// Node には DOMRect がない
vi.stubGlobal(
  'DOMRect',
  class {
    readonly left: number
    readonly top: number
    readonly right: number
    readonly bottom: number
    constructor(
      readonly x = 0,
      readonly y = 0,
      readonly width = 0,
      readonly height = 0,
    ) {
      ;[this.left, this.top, this.right, this.bottom] = [x, y, x + width, y + height]
    }
  },
)

const origin = { x: 100, y: 100 }

describe('constrain', () => {
  test.each([
    { point: { x: 130, y: 110 }, expected: { x: 130, y: 130 } },
    { point: { x: 60, y: 110 }, expected: { x: 60, y: 140 } },
    { point: { x: 90, y: 50 }, expected: { x: 50, y: 50 } },
  ])('四角は、引いた向きのまま正方形になる $point', ({ point, expected }) => {
    expect(constrain('rectangle', origin, point)).toEqual(expected)
  })

  test('線は 15 度刻みになり、長さは変わらない', () => {
    const end = constrain('pen', origin, { x: 102, y: 300 })
    expect(end.x).toBeCloseTo(100)
    expect(end.y).toBeCloseTo(100 + Math.hypot(2, 200))
    const diagonal = constrain('arrow', origin, { x: 200, y: 195 })
    expect(diagonal.x - origin.x).toBeCloseTo(diagonal.y - origin.y)
  })
})

describe('arrowOutline', () => {
  test('先端が終点に来て、軸をはさんで対称になる', () => {
    const outline = arrowOutline({ x: 0, y: 0 }, { x: 200, y: 0 }, 4)
    expect(Math.max(...outline.map(({ x }) => x))).toBe(200)
    expect(outline.reduce((sum, { y }) => sum + y, 0)).toBeCloseTo(0)
  })
  test('短い矢印でも、三角は矢印の長さを超えない', () => {
    const outline = arrowOutline({ x: 0, y: 0 }, { x: 10, y: 0 }, 16)
    expect(Math.min(...outline.map(({ x }) => x))).toBeGreaterThanOrEqual(0)
  })
  test('長さがなければ何も描かない', () => {
    expect(arrowOutline(origin, origin, 4)).toEqual([])
    expect(shapePath('arrow', [origin, origin], 4)).toBe('')
  })
})

describe('shapePath', () => {
  test('1 点だけの線は、点として描ける長さ 0 の線になる', () => {
    expect(shapePath('pen', [origin], 4)).toBe('M100 100L100 100')
  })
  test('手描きの線は、最初と最後の点を必ず通る', () => {
    const path = shapePath('pen', [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 10 }], 4)
    expect(path).toBe('M0 0Q10 0 10 5Q10 10 15 10L20 10')
  })
  test('四角は、どの向きに引いても同じ形になる', () => {
    const corner = { x: 150, y: 140 }
    expect(shapePath('rectangle', [corner, origin], 4)).toBe(shapePath('rectangle', [origin, corner], 4))
  })
})

describe('stretch', () => {
  const box = [{ x: 0, y: 0 }, { x: 100, y: 50 }]
  const [anchor, corner] = [{ x: 0, y: 0 }, { x: 100, y: 50 }]
  test('反対の角を止めたまま、縦と横が別々に伸びる', () => {
    expect(stretch(box, anchor, corner, { x: 200, y: 25 }, false)).toEqual([{ x: 0, y: 0 }, { x: 200, y: 25 }])
  })
  test('反対側まで引くと裏返る', () => {
    expect(stretch(box, anchor, corner, { x: -100, y: 50 }, false)[1]).toEqual({ x: -100, y: 50 })
  })
  test('Shift では縦横の比が変わらない', () => {
    const [, end] = stretch(box, anchor, corner, { x: 210, y: 80 }, true)
    expect((end?.x ?? 0) / (end?.y ?? 1)).toBeCloseTo(2)
  })
  test('回してあっても、反対の角は画面の上で動かず、引いた角はマウスに付いてくる', () => {
    const rotation = Math.PI / 6
    const center = { x: 50, y: 25 }
    const [fixed, grabbed] = [turn(anchor, center, rotation), turn(corner, center, rotation)]
    const [dx, dy] = [40, 70]
    const points = stretch(box, anchor, corner, { x: corner.x + dx, y: corner.y + dy }, false, rotation)
    const [start = origin, end = origin] = points
    const moved = centerOf(new DOMRect(start.x, start.y, end.x - start.x, end.y - start.y))
    expect(turn(start, moved, rotation).x).toBeCloseTo(fixed.x)
    expect(turn(start, moved, rotation).y).toBeCloseTo(fixed.y)
    expect(turn(end, moved, rotation).x).toBeCloseTo(grabbed.x + dx)
    expect(turn(end, moved, rotation).y).toBeCloseTo(grabbed.y + dy)
  })
  test('まっすぐな横線は、縦に引いても傾かない', () => {
    const line = [{ x: 0, y: 10 }, { x: 100, y: 10 }]
    expect(stretch(line, { x: 0, y: 10 }, { x: 100, y: 10 }, { x: 50, y: 90 }, false)).toEqual([{ x: 0, y: 10 }, { x: 50, y: 10 }])
  })
})

describe('turnedBounds', () => {
  test('直角に回すと、真ん中を保って縦と横が入れ替わる', () => {
    const { x, y, width, height } = turnedBounds(new DOMRect(0, 0, 100, 40), Math.PI / 2)
    for (const [actual, expected] of [[x, 30], [y, -30], [width, 40], [height, 100]] as const) expect(actual).toBeCloseTo(expected)
  })
})
