import type { Rect } from './layout.ts'

type Pixels = { data: ArrayLike<number>; width: number; height: number }

/** 画面の外など、元の画素がないマスの色。 */
const UNKNOWN = [128, 128, 128]

/** マスの境目の画素。画像の外には出さない。 */
const edge = (start: number, size: number, ratio: number, limit: number) =>
  Math.min(Math.max(Math.round(start + size * ratio), 0), limit)

/**
 * 画像の area（画素）を columns × rows のマスに分け、マスごとの平均の色を R、G、B の順に並べる。
 * 透明な画素は数えない。透明な画素しかないマスは、いちばん近いマスの色にする。
 */
export function averageCells({ data, width, height }: Pixels, area: Rect, columns: number, rows: number): number[] {
  const cells = Array.from({ length: columns * rows }, (_, index) => {
    const column = index % columns
    const row = Math.floor(index / columns)
    const left = edge(area.x, area.width, column / columns, width)
    const right = edge(area.x, area.width, (column + 1) / columns, width)
    const top = edge(area.y, area.height, row / rows, height)
    const bottom = edge(area.y, area.height, (row + 1) / rows, height)
    if (left >= right || top >= bottom) return UNKNOWN
    const sum = [0, 0, 0]
    let count = 0
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        if (data[(y * width + x) * 4 + 3] !== 255) continue
        count++
        for (let channel = 0; channel < 3; channel++) {
          sum[channel] = (sum[channel] ?? 0) + (data[(y * width + x) * 4 + channel] ?? 0)
        }
      }
    }
    return count === 0 ? null : sum.map((value) => Math.round(value / count))
  })
  // 色の分かっているマスから、隣へ順に広げる
  const queue = cells.flatMap((color, index) => (color && color !== UNKNOWN ? [index] : []))
  for (const index of queue) {
    const column = index % columns
    const neighbors = [column > 0 ? index - 1 : -1, column < columns - 1 ? index + 1 : -1, index - columns, index + columns]
    for (const next of neighbors) {
      if (cells[next] !== null) continue
      cells[next] = cells[index] ?? UNKNOWN
      queue.push(next)
    }
  }
  return cells.flatMap((color) => color ?? UNKNOWN)
}
