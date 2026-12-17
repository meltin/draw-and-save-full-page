import { describe, expect, test } from 'vitest'
import { type Frame, imageScale, maxPdfPageHeight, planLayout, type Rect, type Size, splitTiles } from '../src/layout.ts'

const frames = (...offsets: number[]): Frame[] => offsets.map((offset) => ({ offset, overlayTop: null }))
const whole = ({ width, height }: Size): Rect => ({ x: 0, y: 0, width, height })

/** 列 x の出力の各行が、どの撮影の何行目かを並べる。 */
function rowsAt(x: number, plan: ReturnType<typeof planLayout>): string[] {
  const rows = Array.from({ length: plan.height }, () => '-')
  for (const { frame, source, y } of plan.draws) {
    if (x < source.x || x >= source.x + source.width) continue
    for (let row = 0; row < source.height; row++) rows[y + row] = `${frame}:${source.y + row}`
  }
  return rows
}

describe('planLayout', () => {
  const image = { width: 4, height: 10 }

  test('1 枚で収まるなら、そのまま使う', () => {
    const plan = planLayout(image, whole(image), frames(0))
    expect(plan).toMatchObject({ width: 4, height: 10, fillers: [] })
    expect(rowsAt(0, plan)).toEqual(Array.from({ length: 10 }, (_, row) => `0:${row}`))
  })

  test('重なりは先に撮ったほうを残し、どの行も元の位置に 1 回だけ出る', () => {
    const offsets = [0, 9, 18, 21]
    const rows = rowsAt(0, planLayout(image, whole(image), frames(...offsets)))
    expect(rows).toHaveLength(31)
    const source = rows.map((row) => row.split(':').map(Number))
    expect(source.map(([frame = 0, row = 0]) => (offsets[frame] ?? 0) + row)).toEqual(rows.map((_, y) => y))
    expect(rows.slice(9, 11)).toEqual(['0:9', '1:1'])
    expect(rows.slice(27, 29)).toEqual(['2:9', '3:7'])
  })

  test('下端の固定要素がある行は、最後の 1 枚で上書きする', () => {
    const plan = planLayout(image, whole(image), [
      { offset: 0, overlayTop: null },
      { offset: 2, overlayTop: 6 },
    ])
    expect(rowsAt(0, plan)).toEqual([
      ...Array.from({ length: 8 }, (_, row) => `0:${row}`),
      '1:6',
      '1:7',
      '1:8',
      '1:9',
    ])
  })

  test('内側のスクロール領域だけを伸ばし、上は最初、下は最後の 1 枚から取る', () => {
    const plan = planLayout(image, { x: 1, y: 2, width: 2, height: 5 }, frames(0, 4, 6))
    expect(plan.height).toBe(16)
    expect(rowsAt(1, plan).join(' ')).toBe(
      '0:0 0:1 0:2 0:3 0:4 0:5 0:6 1:3 1:4 1:5 1:6 2:5 2:6 2:7 2:8 2:9',
    )
    expect(rowsAt(0, plan).slice(7, 13)).toEqual(Array.from({ length: 6 }, () => '-'))
    expect(plan.fillers).toEqual([
      { x: 0, y: 7, width: 1, height: 6 },
      { x: 3, y: 7, width: 1, height: 6 },
    ])
  })

  test('進まなかった撮影は何も足さない', () => {
    const plan = planLayout(image, whole(image), frames(0, 5, 5))
    expect(plan.height).toBe(15)
    expect(plan.draws).toHaveLength(2)
  })
})

describe('splitTiles', () => {
  test.each([
    { width: 2880, height: 1000, count: 1 },
    { width: 2880, height: 32_767, count: 1 },
    { width: 2880, height: 32_768, count: 2 },
    { width: 7680, height: 100_000, count: 6 },
  ])('$width x $height は $count 枚', ({ width, height, count }) => {
    const tiles = splitTiles({ width, height })
    expect(tiles).toHaveLength(count)
    expect(tiles.reduce((next, tile) => (tile.top === next ? next + tile.height : NaN), 0)).toBe(height)
    for (const tile of tiles) expect(tile.height * width).toBeLessThanOrEqual(2 ** 27)
  })

  test('PDF のページは 14400pt に収める', () => {
    expect(splitTiles({ width: 1000, height: 19_201 }, maxPdfPageHeight(1))).toEqual([
      { top: 0, height: 19_200 },
      { top: 19_200, height: 1 },
    ])
  })
})

describe('imageScale', () => {
  test('innerWidth の丸めに引きずられず devicePixelRatio を使う', () => {
    expect(imageScale(1512, 1375, 1.1)).toBe(1.1)
  })
  test('実際の画像と大きく違うときは画像に合わせる', () => {
    expect(imageScale(1280, 1280, 2)).toBe(1)
  })
})
