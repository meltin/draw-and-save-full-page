import { expect, test } from 'vitest'
import { averageCells } from '../src/mosaic.ts'

/** 左半分が黒、右半分が白の 4 × 2 の画像。 */
const image = {
  width: 4,
  height: 2,
  data: Array.from({ length: 8 }, (_, index) => (index % 4 < 2 ? [0, 0, 0, 255] : [255, 255, 255, 255])).flat(),
}

test('マスごとに平均の色になる', () => {
  expect(averageCells(image, { x: 0, y: 0, width: 4, height: 2 }, 2, 1)).toEqual([0, 0, 0, 255, 255, 255])
  expect(averageCells(image, { x: 0, y: 0, width: 4, height: 2 }, 1, 1)).toEqual([128, 128, 128])
})

/** from 列目から右を透明にする。 */
const erase = (from: number) => ({
  ...image,
  data: image.data.map((value, index) => (index % 4 === 3 && Math.floor(index / 4) % 4 >= from ? 0 : value)),
})

test('透明な画素は数えず、全部が透明なマスには、近くのマスの色が入る', () => {
  const area = { x: 0, y: 0, width: 4, height: 2 }
  expect(averageCells(erase(3), area, 1, 1)).toEqual([85, 85, 85])
  expect(averageCells(erase(2), area, 2, 1)).toEqual([0, 0, 0, 0, 0, 0])
  expect(averageCells(erase(0), area, 2, 1)).toEqual([128, 128, 128, 128, 128, 128])
})

test('画像の外は灰色にし、一部だけ外に出たマスは中の画素だけで決める', () => {
  expect(averageCells(image, { x: 2, y: 0, width: 4, height: 2 }, 2, 1)).toEqual([255, 255, 255, 128, 128, 128])
  expect(averageCells(image, { x: 3, y: 0, width: 4, height: 2 }, 1, 1)).toEqual([255, 255, 255])
})
