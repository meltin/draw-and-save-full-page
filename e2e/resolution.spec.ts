import { expect, test } from './extension.ts'
import { concat, decodePdf, decodePng, expectStripes, stripes } from './pixels.ts'

for (const scale of [1, 1.1, 1.5, 2]) {
  test.describe(`倍率 ${scale}`, () => {
    test.use({ scale })
    test('縮小せず、1px もずれずにつながる', async ({ extension }) => {
      await extension.open(stripes(6000))
      const [file] = await extension.capture('png')
      const image = decodePng(file ?? Buffer.alloc(0))
      expect(image).toMatchObject({ width: Math.round(1000 * scale), height: Math.round(6000 * scale) })
      expectStripes(image, { scale })
    })
  })
}

test.describe('長いページ', () => {
  test.use({ scale: 2 })

  test('PNG は同じ解像度のまま複数枚に分かれる', async ({ extension }) => {
    await extension.open(stripes(36_000))
    const files = await extension.capture('png', 3)
    const image = concat(files.map(decodePng))
    expect(image).toMatchObject({ width: 2000, height: 72_000 })
    expectStripes(image, { scale: 2 })
    expect(extension.downloadNames().toSorted().map((name) => name.slice(-6))).toEqual(['-1.png', '-2.png', '-3.png'])
  })

  test('PDF は劣化させずにページに分かれる', async ({ extension }) => {
    await extension.open(stripes(20_000))
    const [file] = await extension.capture('pdf')
    const { pages, boxes } = decodePdf(file ?? Buffer.alloc(0))
    expect(pages).toHaveLength(2)
    expect(boxes.map(([, , width, height]) => ({ width, height }))).toEqual(
      pages.map(({ height }) => ({ width: 750, height: expect.closeTo((height / 2) * 0.75, 2) })),
    )
    const image = concat(pages)
    expect(image).toMatchObject({ width: 2000, height: 40_000 })
    expectStripes(image, { scale: 2 })
  })
})

test('画面より短いページは、画面の大きさで保存する', async ({ extension }) => {
  await extension.open(stripes(200))
  const height = await extension.page.evaluate(() => innerHeight)
  const [file] = await extension.capture('png')
  const image = decodePng(file ?? Buffer.alloc(0))
  expect(image.height).toBe(height)
  expectStripes(image, { to: 200 })
  expect(extension.downloadNames()[0]).toMatch(/^テスト_ページ \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.png$/)
})
