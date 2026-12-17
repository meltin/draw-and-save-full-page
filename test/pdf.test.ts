import { deflateSync, inflateSync } from 'node:zlib'
import { describe, expect, test } from 'vitest'
import { buildPdf, filterRows } from '../src/pdf.ts'

const image = (width: number, height: number) => ({
  width,
  height,
  data: new Blob([new Uint8Array(deflateSync(new Uint8Array((width * 3 + 1) * height)))]),
})

describe('filterRows', () => {
  test('帯に分けて渡しても、元の RGB に戻せる', () => {
    const width = 3
    const rgba = Uint8ClampedArray.from({ length: width * 4 * 5 }, (_, index) => (index * 73) % 256)
    const previous = new Uint8Array(width * 3)
    const filtered = [rgba.subarray(0, width * 4 * 2), rgba.subarray(width * 4 * 2)].flatMap((band) => [
      ...filterRows(band, width, previous),
    ])

    const stride = width * 3
    const above = new Uint8Array(stride)
    const restored = Array.from({ length: 5 }, (_, row) => {
      const line = filtered.slice(row * (stride + 1), (row + 1) * (stride + 1))
      expect(line[0]).toBe(2)
      return line.slice(1).map((value, index) => (above[index] = (value + (above[index] ?? 0)) & 255))
    }).flat()
    expect(restored).toEqual([...rgba].filter((_, index) => index % 4 !== 3))
  })
})

describe('buildPdf', () => {
  test('xref が各オブジェクトの先頭を指し、ページの大きさは CSS の寸法になる', async () => {
    const bytes = Buffer.from(await buildPdf([image(200, 400), image(200, 100)], 2).arrayBuffer())
    const text = bytes.toString('latin1')

    const xrefStart = Number(/startxref\n(\d+)/.exec(text)?.[1])
    expect(text.slice(xrefStart, xrefStart + 4)).toBe('xref')
    const offsets = [...text.slice(xrefStart).matchAll(/^(\d{10}) 00000 n $/gm)].map((match) => Number(match[1]))
    expect(offsets).toHaveLength(8)
    offsets.forEach((offset, index) => expect(text.slice(offset).startsWith(`${index + 1} 0 obj\n`)).toBe(true))

    expect([...text.matchAll(/MediaBox \[(.*?)\]/g)].map((match) => match[1])).toEqual([
      '0 0 75.000 150.000',
      '0 0 75.000 37.500',
    ])
    const stream = /\/Subtype \/Image[^]*?\/Length (\d+) >>\nstream\n/.exec(text)
    const start = (stream?.index ?? 0) + (stream?.[0].length ?? 0)
    expect(inflateSync(bytes.subarray(start, start + Number(stream?.[1])))).toHaveLength(601 * 400)
  })
})
