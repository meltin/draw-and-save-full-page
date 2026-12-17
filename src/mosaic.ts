import type { Rect } from './layout.ts'

type Pixels = { data: ArrayLike<number>; width: number; height: number }

/** 画面の外など、元の画素がないマスの色。 */
const UNKNOWN = [128, 128, 128]

/** マスの境目の画素。画像の外には出さない。 */
const edge = (start: number, size: number, ratio: number, limit: number) =>
  Math.min(Math.max(Math.round(start + size * ratio), 0), limit)

/** 画像の area（画素）を columns × rows のマスに分け、マスごとの平均の色を R、G、B の順に並べる。 */
export function averageCells({ data, width, height }: Pixels, area: Rect, columns: number, rows: number): number[] {
  return Array.from({ length: columns * rows }, (_, index) => {
    const column = index % columns
    const row = Math.floor(index / columns)
    const left = edge(area.x, area.width, column / columns, width)
    const right = edge(area.x, area.width, (column + 1) / columns, width)
    const top = edge(area.y, area.height, row / rows, height)
    const bottom = edge(area.y, area.height, (row + 1) / rows, height)
    const count = (right - left) * (bottom - top)
    if (count <= 0) return UNKNOWN
    const sum = [0, 0, 0]
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        for (let channel = 0; channel < 3; channel++) {
          sum[channel] = (sum[channel] ?? 0) + (data[(y * width + x) * 4 + channel] ?? 0)
        }
      }
    }
    return sum.map((value) => Math.round(value / count))
  }).flat()
}
