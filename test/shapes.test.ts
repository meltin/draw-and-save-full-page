import { describe, expect, test } from 'vitest'
import { arrowOutline, constrain, shapePath } from '../src/shapes.ts'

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
