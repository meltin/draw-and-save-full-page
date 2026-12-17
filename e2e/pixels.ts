import { inflateSync } from 'node:zlib'
import { expect } from '@playwright/test'
import { PNG } from 'pngjs'

export type Image = { width: number; height: number; channels: number; data: Uint8Array }
type Color = [number, number, number]

export const STRIPE = 20

/** 何番目の帯かを色で表す。1px でもずれ・重複・欠落があれば、帯の境目が合わなくなる。 */
export const stripeColor = (index: number): Color => [index & 255, (index >> 8) * 30, 200]

export const stripes = (height: number) =>
  `<style>body{margin:0}.stripe{height:${STRIPE}px}</style>` +
  Array.from(
    { length: height / STRIPE },
    (_, index) => `<div class="stripe" style="background:rgb(${stripeColor(index).join()})"></div>`,
  ).join('')

export function decodePng(file: Buffer): Image {
  const { width, height, data } = PNG.sync.read(file)
  return { width, height, channels: 4, data }
}

export function decodePdf(file: Buffer): { pages: Image[]; boxes: number[][] } {
  const text = file.toString('latin1')
  const header =
    /\/Subtype \/Image \/Width (\d+) \/Height (\d+)[^\n]*\/Predictor 15 [^\n]*\/Length (\d+) >>\nstream\n/g
  const pages = [...text.matchAll(header)].map((match): Image => {
    const [width = 0, height = 0, length = 0] = match.slice(1).map(Number)
    const start = match.index + match[0].length
    const filtered = inflateSync(file.subarray(start, start + length))
    const stride = width * 3
    const data = new Uint8Array(stride * height)
    for (let y = 0; y < height; y++) {
      const row = y * (stride + 1)
      expect(filtered[row]).toBe(2)
      for (let x = 0; x < stride; x++) {
        data[y * stride + x] = (filtered[row + 1 + x] ?? 0) + (y > 0 ? (data[(y - 1) * stride + x] ?? 0) : 0)
      }
    }
    return { width, height, channels: 3, data }
  })
  const boxes = [...text.matchAll(/MediaBox \[(.*?)\]/g)].map((match) => (match[1] ?? '').split(' ').map(Number))
  return { pages, boxes }
}

export function concat(images: readonly Image[]): Image {
  const { width = 0, channels = 4 } = images[0] ?? {}
  return {
    width,
    channels,
    height: images.reduce((sum, { height }) => sum + height, 0),
    data: Buffer.concat(images.map(({ data }) => data)),
  }
}

export function pixel({ width, channels, data }: Image, x: number, y: number): Color {
  const start = (y * width + x) * channels
  return [data[start] ?? -1, data[start + 1] ?? -1, data[start + 2] ?? -1]
}

type StripeOptions = { scale?: number; x?: number; from?: number; to?: number; origin?: number }

/** 列 x の from 行目から to 行目の手前までが、origin 行目から始まる帯のとおりか。 */
export function expectStripes(image: Image, options: StripeOptions = {}): void {
  const { scale = 1, x = 5, from = 0, to = image.height, origin = 0 } = options
  const wrong = Array.from({ length: to - from }, (_, index) => from + index)
    .map((y) => ({
      y,
      actual: pixel(image, x, y).join(),
      expected: stripeColor(Math.floor((y - origin) / Math.round(STRIPE * scale))).join(),
    }))
    .filter(({ actual, expected }) => actual !== expected)
  expect({ count: wrong.length, first: wrong[0] }).toEqual({ count: 0, first: undefined })
}

export const RED = [255, 0, 0]
export const GREEN = [0, 255, 0]
export const BLUE = [0, 0, 255]

/** 列 x で、その色が続く範囲をすべて返す。 */
export function bands(image: Image, x: number, color: number[]): [number, number][] {
  const found: [number, number][] = []
  for (let y = 0; y < image.height; y++) {
    if (pixel(image, x, y).join() !== color.join()) continue
    const last = found.at(-1)
    if (last && last[1] === y) last[1] = y + 1
    else found.push([y, y + 1])
  }
  return found
}

/** 幅 600px、高さ 300px の赤い画像。 */
export const redSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="#f00"/></svg>'
