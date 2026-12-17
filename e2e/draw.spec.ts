import { expect, test } from './extension.ts'
import { bands, BLUE, decodePdf, decodePng, expectStripes, pixel, RED, redSvg, stripes } from './pixels.ts'

const INK = [255, 59, 48]
const HIGHLIGHT = [255, 235, 153] // 白の上の #FFCC00、不透明度 0.4

const decode = ([file]: Buffer[]) => decodePng(file ?? Buffer.alloc(0))
const thickness = (band: number[] | undefined) => (band?.[1] ?? 0) - (band?.[0] ?? 0)
const white = (height: number, extra = '') =>
  `<style>body{margin:0;background:#fff}</style><div style="height:${height}px"></div>${extra}`

test.describe('描く', () => {
  test('矢印以外の道具で描いたものが、ページの位置のとおりに保存される', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(3000))
    await extension.startDrawing()
    await extension.stroke([[100, 100], [200, 100]])
    await page.mouse.wheel(0, 1000)
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(1000)
    await page.keyboard.press('r')
    await extension.stroke([[100, 200], [300, 300]])
    await page.keyboard.press('h')
    await extension.stroke([[500, 250], [700, 250]])

    const image = decode(await extension.capture('png'))
    expect(image.height).toBe(3000)
    expect(bands(image, 150, INK)).toEqual([[98, 102], [1198, 1202], [1298, 1302]])
    expect(bands(image, 600, HIGHLIGHT)).toEqual([[1241, 1259]])
  })

  test('矢印と文字も、描いた場所に保存される', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(2000))
    await extension.startDrawing()
    await page.mouse.wheel(0, 800)
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(800)
    await page.keyboard.press('a')
    await extension.stroke([[100, 100], [300, 100]])
    await page.keyboard.press('t')
    await page.mouse.click(500, 200)
    await page.keyboard.type('■')

    const image = decode(await extension.capture('png'))
    // 矢印は根元が細く、先のほうが太い
    const [tail] = bands(image, 120, INK)
    const [head] = bands(image, 285, INK)
    expect(thickness(tail)).toBeGreaterThan(0)
    expect(thickness(head)).toBeGreaterThan(thickness(tail))
    expect(((head?.[0] ?? 0) + (head?.[1] ?? 0)) / 2).toBeCloseTo(900, -1)
    const [letter] = bands(image, 510, INK)
    expect(((letter?.[0] ?? 0) + (letter?.[1] ?? 0)) / 2).toBeCloseTo(1000, -1)
  })

  test('画面 3 枚分をまたぐ線が、途切れず重ならずにつながる', async ({ extension }) => {
    const { page } = extension
    await extension.open(stripes(4000))
    await extension.startDrawing()
    await page.keyboard.press('r')
    await page.mouse.move(100, 100)
    await page.mouse.down()
    await page.mouse.wheel(0, 2000)
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(2000)
    await page.mouse.move(300, 400)
    await page.mouse.up()

    const image = decode(await extension.capture('png'))
    expect(bands(image, 100, INK)).toEqual([[100, 2400]])
    expect(bands(image, 200, INK)).toEqual([[98, 102], [2398, 2402]])
    expectStripes(image, { x: 5 })
  })

  test('描いたものは PDF にも入る', async ({ extension }) => {
    await extension.open(white(1500))
    await extension.startDrawing()
    await extension.stroke([[100, 100], [200, 100]])
    const [file] = await extension.capture('pdf')
    const [page] = decodePdf(file ?? Buffer.alloc(0)).pages
    if (!page) throw new Error('no page')
    expect(bands(page, 150, INK)).toEqual([[98, 102]])
  })

  test('道具の帯やツールバーは写らない', async ({ extension }) => {
    const { page } = extension
    await extension.open(stripes(2000))
    await extension.startDrawing()
    await page.keyboard.press('t')
    await page.mouse.click(700, 300)
    await page.keyboard.type('a')
    const image = decode(await extension.capture('png'))
    expect(image).toMatchObject({ width: 1000, height: 2000 })
    for (const x of [300, 500, 600]) expectStripes(image, { x })
    await expect(page.locator('draw-and-save .bar')).toBeVisible()
  })

  test('ページの右下の端からはみ出して描いても、保存する大きさは変わらない', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(1500))
    await extension.startDrawing()
    await page.mouse.wheel(0, 5000)
    const viewport = await page.evaluate(() => [innerWidth, innerHeight, document.documentElement.scrollHeight] as const)
    const [width, height, full] = viewport
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(full - height)
    await page.keyboard.press('h')
    await extension.stroke([[width - 100, height - 3], [width - 2, height - 3]])
    await page.keyboard.press('t')
    await page.mouse.click(width - 20, height - 60)
    await page.keyboard.type('long text\n\n\n\n\n\n\nend')
    await page.keyboard.press('Escape')
    expect(await page.evaluate(() => [innerWidth, innerHeight, document.documentElement.scrollHeight])).toEqual(viewport)
    expect(decode(await extension.capture('png'))).toMatchObject({ width, height: 1500 })
  })

  test('Shift を押している間は、まっすぐな線になる', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(700))
    await extension.startDrawing()
    await page.keyboard.down('Shift')
    await extension.stroke([[100, 100], [250, 160], [400, 110]])
    await page.keyboard.up('Shift')
    const image = decode(await extension.capture('png'))
    for (const x of [120, 250, 380]) expect(bands(image, x, INK)).toEqual([[98, 102]])
  })
})

test.describe('ショートカット', () => {
  test('描く道具を出し入れでき、撮影中は効かない', async ({ extension }) => {
    const { page, worker } = extension
    const bar = page.locator('draw-and-save .bar')
    // 押したのと同じ知らせを送る。Playwright のキー入力は、拡張のショートカットには届かない
    const press = () =>
      worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
        Reflect.get(chrome.commands.onCommand, 'dispatch').call(chrome.commands.onCommand, 'toggle-drawing', tab)
      })
    await extension.open(stripes(4000))
    await extension.startDrawing()
    await press()
    await expect(bar).toBeHidden()
    await press()
    await expect(bar).toBeVisible()
    await extension.stroke([[100, 100], [200, 100]])

    const popup = await extension.openPopup()
    await popup.click('png')
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0)
    await press()
    const image = decode(await extension.saved(popup))
    expect(bands(image, 150, INK)).toEqual([[98, 102]])
    expectStripes(image, { x: 500 })
    await expect(bar).toBeVisible()
  })
})

test.describe('直す', () => {
  test('取り消し、やり直し、全消去と、その取り消し', async ({ extension }) => {
    const { page } = extension
    const marks = page.locator('draw-and-save .mark')
    await extension.open(white(700))
    await extension.startDrawing()
    await extension.stroke([[100, 100], [200, 100]])
    await extension.stroke([[100, 200], [200, 200]])
    await expect(marks).toHaveCount(2)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(marks).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(marks).toHaveCount(2)
    await page.getByRole('button', { name: await extension.message('clear') }).click()
    await expect(marks).toHaveCount(0)
    await page.getByRole('button', { name: await extension.message('undo') }).click()
    await expect(marks).toHaveCount(2)
  })

  test('閉じると写らず、もう一度開くと戻る', async ({ extension }) => {
    await extension.open(white(700))
    await extension.startDrawing()
    await extension.stroke([[100, 100], [200, 100]])
    await extension.page.keyboard.press('Escape')
    await expect(extension.page.locator('draw-and-save .bar')).toBeHidden()
    expect(bands(decode(await extension.capture('png')), 150, INK)).toEqual([])
    await extension.page.bringToFront()
    await extension.startDrawing()
    await expect(extension.page.locator('draw-and-save .mark')).toBeVisible()
  })

  test('選んだ色と太さは、次のページでも同じになる', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(700))
    await extension.startDrawing()
    await page.getByRole('button', { name: await extension.message('color_blue') }).click()
    await page.getByRole('button', { name: await extension.message('width', '4') }).click()
    await page.reload()
    await extension.startDrawing()
    await extension.stroke([[100, 100], [200, 100]])
    const image = decode(await extension.capture('png'))
    expect(bands(image, 150, [0, 122, 255])).toEqual([[95, 105]])
  })
})

test.describe('文字', () => {
  test('変換中の Esc では確定せず、ほかの場所を押すと確定する', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(700))
    await extension.startDrawing()
    await page.keyboard.press('t')
    await page.mouse.click(300, 200)
    const editor = page.locator('draw-and-save textarea')
    const client = await page.context().newCDPSession(page)
    await client.send('Input.imeSetComposition', { text: 'ぺん', selectionStart: 2, selectionEnd: 2 })
    await editor.evaluate((element) =>
      element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, composed: true })),
    )
    await expect(editor).toBeFocused()
    await client.send('Input.insertText', { text: 'ペン' })
    await page.keyboard.press('Enter')
    await page.keyboard.type('pr')
    await page.keyboard.press('t')
    await page.mouse.click(500, 600)
    await expect(editor).toHaveCount(0)
    await expect(page.locator('draw-and-save .text')).toHaveText('ペン\nprt')
  })

  test('確定しても位置が動かない', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(700))
    await extension.startDrawing()
    await page.keyboard.press('t')
    await page.mouse.click(300, 200)
    await page.keyboard.type('Hello')
    const text = page.locator('draw-and-save .text')
    const before = await text.boundingBox()
    await page.keyboard.press('Escape')
    expect(await text.boundingBox()).toEqual(before)
    await expect(page.locator('draw-and-save .bar')).toBeVisible()
  })
})

test.describe('ページとの関係', () => {
  test('描いたあとで上の画像が読み込まれても、描いた相手から離れない', async ({ extension }) => {
    const { page } = extension
    await page.route('**/*.svg', (route) => route.fulfill({ contentType: 'image/svg+xml', body: redSvg }))
    // 上の画像は、先頭から撮り始めて初めて読み込まれる
    await extension.open(`<style>body{margin:0}</style><div style="height:1200px"></div><img style="display:block">
      <div style="height:1500px"></div><p style="margin:0;height:100px;background:#00f"></p><div style="height:1000px"></div>
      <script>const i=document.querySelector('img');
      new IntersectionObserver(([e])=>{if(e.isIntersecting)i.src='/a.svg'}).observe(i);scrollTo(0,2500)</script>`)
    await extension.startDrawing()
    await extension.stroke([[100, 250], [300, 250]])
    const image = decode(await extension.capture('png'))
    expect(image.height).toBe(4100)
    expect(bands(image, 50, BLUE)).toEqual([[3000, 3100]])
    expect(bands(image, 200, INK)).toEqual([[3048, 3052]])
  })

  test('スクロールバーの分の折り返しが変わっても、囲んだ語からずれない', async ({ extension }) => {
    const { page } = extension
    await extension.open(`<style>body{margin:0 40px;font:20px/30px monospace}b{background:#00f;color:#00f}</style>
      ${'<p>one two three four five six seven eight nine ten eleven twelve</p>'.repeat(60).replaceAll('</p><p>', ' ')} <b>word</b>
      <div style="height:2000px"></div>`)
    await extension.startDrawing()
    await page.locator('b').scrollIntoViewIfNeeded()
    const box = await page.locator('b').boundingBox()
    if (!box) throw new Error('not visible')
    await page.keyboard.press('r')
    await extension.stroke([[box.x - 8, box.y - 8], [box.x + box.width + 8, box.y + box.height + 8]])
    const image = decode(await extension.capture('png'))
    const x = Math.round(box.x + box.width / 2)
    const [top, bottom] = bands(image, x, INK)
    const [word] = bands(image, x, BLUE)
    expect((word?.[0] ?? 0) - (top?.[1] ?? 0)).toBeCloseTo(6, 0)
    expect((bottom?.[0] ?? 0) - (word?.[1] ?? 0)).toBeCloseTo(6, 0)
  })

  test('内側のスクロール領域でも、ホイールが届き、描いたものが中身に付いていく', async ({ extension }) => {
    const { page } = extension
    await extension.open(`<style>html,body{height:100%}body{display:grid;grid:50px 1fr/200px 1fr}main{overflow:auto}</style>
      <header style="grid-column:1/3;background:#f00"></header><nav style="background:#00f"></nav><main>${stripes(5000)}</main>`)
    await extension.startDrawing()
    await page.mouse.move(500, 300)
    await page.mouse.wheel(0, 1500)
    await expect.poll(() => page.evaluate(() => document.querySelector('main')?.scrollTop)).toBe(1500)
    await extension.stroke([[400, 300], [600, 300]])
    // 枠の側から中身へかかる四角
    await page.keyboard.press('r')
    await extension.stroke([[100, 200], [300, 400]])
    await page.mouse.move(500, 300)
    await page.mouse.wheel(0, 100)
    await expect
      .poll(async () => (await page.locator('draw-and-save .viewport .mark path').boundingBox())?.y)
      .toBeCloseTo(198, 0)

    const image = decode(await extension.capture('png'))
    expect(image.height).toBe(5050)
    expect(bands(image, 500, INK)).toEqual([[1798, 1802]])
    expect(bands(image, 150, INK)).toEqual([[198, 202], [398, 402]])
    expect(bands(image, 250, INK)).toEqual([[198, 202], [398, 402]])
    expectStripes(image, { x: 800, from: 50, origin: 50 })
  })

  test('ページの 1 文字キーを奪わず、「ページを操作」の間はページに触れる', async ({ extension }) => {
    const { page } = extension
    await extension.open(`${white(300)}<input autofocus><button onclick="this.textContent='押した'">押す</button>`)
    await page.locator('input').focus()
    await extension.startDrawing()
    await page.keyboard.press('a')
    await expect(page.locator('input')).toHaveValue('')
    await page.keyboard.press('v')
    await page.getByRole('button', { name: '押す' }).click()
    await expect(page.getByRole('button', { name: '押した' })).toBeVisible()
    await page.locator('input').click()
    await page.keyboard.type('pat')
    await expect(page.locator('input')).toHaveValue('pat')
  })

  test('スクリプトと style を厳しく禁じるページでも、描けて保存できる', async ({ extension }) => {
    const policy = `default-src 'none'; style-src 'none'; img-src 'none'; require-trusted-types-for 'script'`
    await extension.open(`<meta http-equiv="Content-Security-Policy" content="${policy}"><pre>${'a\n'.repeat(80)}</pre>`)
    await extension.startDrawing()
    await expect(extension.page.locator('draw-and-save .bar svg.icon').first()).toBeVisible()
    await extension.stroke([[300, 100], [500, 100]])
    expect(bands(decode(await extension.capture('png')), 400, INK)).toEqual([[98, 102]])
  })

  test('文字の大きさを変えているページでも、ツールバーの大きさは同じ', async ({ extension }) => {
    const bar = extension.page.locator('draw-and-save .bar')
    const sizes: unknown[] = []
    for (const style of ['', '<style>html{font-size:62.5%}*{font-size:30px!important;box-sizing:content-box}</style>']) {
      await extension.open(white(700, style))
      await extension.startDrawing()
      const box = await bar.boundingBox()
      sizes.push([box?.width, box?.height])
    }
    expect(sizes[1]).toEqual(sizes[0])
  })

  test('ツールバーの「保存」で popup が開き、そこから保存できる', async ({ extension }) => {
    await extension.open(white(1000, '<style>body{border-top:10px solid #f00}</style>'))
    await extension.startDrawing()
    await extension.page.getByRole('button', { name: await extension.message('save') }).click()
    const popup = await extension.attachPopup()
    await popup.click('png')
    const image = decode(await extension.saved(popup))
    expect(pixel(image, 5, 5)).toEqual(RED)
  })

  test('ツールバーは動かせて、画面の外には出ない', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(700))
    await extension.startDrawing()
    const bar = page.locator('draw-and-save .bar')
    const grip = await page.locator('draw-and-save .grip').boundingBox()
    if (!grip) throw new Error('not visible')
    await extension.stroke([[grip.x + 8, grip.y + 16], [-500, -500]])
    const box = await bar.boundingBox()
    expect(box?.x).toBeCloseTo(8, 0)
    expect(box?.y).toBeCloseTo(40, 0)
    await expect(page.locator('draw-and-save .mark')).toHaveCount(0)
  })
})
