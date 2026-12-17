import { type Extension, expect, test } from './extension.ts'
import { bands, BLUE, decodePdf, decodePng, expectStripes, GREEN, pixel, RED, redSvg, STRIPE, stripeColor, stripes } from './pixels.ts'

const INK = [255, 59, 48]
const HIGHLIGHT = [255, 235, 153] // 白の上の #FFCC00、不透明度 0.4

const decode = ([file]: Buffer[]) => decodePng(file ?? Buffer.alloc(0))
const thickness = (band: number[] | undefined) => (band?.[1] ?? 0) - (band?.[0] ?? 0)
const white = (height: number, extra = '') =>
  `<style>body{margin:0;background:#fff}</style><div style="height:${height}px"></div>${extra}`

/** 大きな画面のように、色の読み取りに時間がかかるようにする。count 回目まで。 */
const slowDownReading = ({ worker }: Extension, ms: number, count = Infinity) =>
  worker.evaluate(
    ([delay, limit]) => {
      const original = chrome.tabs.captureVisibleTab.bind(chrome.tabs)
      const calls: number[] = []
      Object.assign(chrome.tabs, {
        captureVisibleTab: async (windowId: number, options: chrome.extensionTypes.ImageDetails) => {
          const dataUrl = await original(windowId, options)
          if (calls.push(1) <= limit) await new Promise((resolve) => setTimeout(resolve, delay))
          return dataUrl
        },
      })
    },
    [ms, count === Infinity ? Number.MAX_SAFE_INTEGER : count] as const,
  )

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
    // 線の真ん中では、角の丸みの分だけ短い
    expect(bands(image, 100, INK)).toEqual([[102, 2398]])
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

  test('ページの入力欄や iframe にフォーカスが残っていても、描けば取り消しのキーが効く', async ({ extension }) => {
    const { page } = extension
    const marks = page.locator('draw-and-save .mark')
    await extension.open(`${white(700)}<input style="position:fixed;top:600px;left:0"><div id="shadow"></div>
      <iframe srcdoc="<input>" style="position:fixed;top:600px;left:300px"></iframe>
      <script>document.querySelector('#shadow').attachShadow({ mode: 'open' }).innerHTML = '<input>'</script>`)
    await extension.startDrawing()
    const focuses = [
      () => document.querySelector('input')?.focus(),
      () => document.querySelector('#shadow')?.shadowRoot?.querySelector('input')?.focus(),
      () => document.querySelector('iframe')?.contentDocument?.querySelector('input')?.focus(),
    ]
    for (const focus of focuses) {
      await page.evaluate(focus)
      await extension.stroke([[100, 100], [200, 100]])
      await expect(marks).toHaveCount(1)
      await page.keyboard.press('ControlOrMeta+z')
      await expect(marks).toHaveCount(0)
    }
  })

  test('拡張を入れ直しても、ページに残った前のスクリプトが取り消しのキーを横取りしない', async ({ extension }) => {
    const { page } = extension
    const marks = page.locator('draw-and-save .mark')
    await extension.open(white(700))
    await extension.startDrawing()
    await extension.stroke([[100, 100], [200, 100]])
    await extension.reload()
    await extension.startDrawing()
    await expect(marks).toHaveCount(0)
    await extension.stroke([[100, 200], [200, 200]])
    await expect(marks).toHaveCount(1)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(marks).toHaveCount(0)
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

/** スポットライトの外で暗くなった、帯のページの y 行目の色。 */
const dimmedStripe = (y: number) => stripeColor(Math.floor(y / STRIPE)).map((value) => value * 0.45)

test.describe('選択', () => {
  test('動かす、伸ばす、色を変える、消すができ、ひとつずつ取り消せる', async ({ extension }) => {
    const { page } = extension
    const ink = page.locator('draw-and-save .mark path').first()
    const box = async () => {
      const { x = 0, y = 0, width = 0, height = 0 } = (await ink.boundingBox()) ?? {}
      return [x, y, width, height].map(Math.round)
    }
    await extension.open(white(1500))
    await extension.startDrawing()
    await page.keyboard.press('r')
    await extension.stroke([[100, 100], [300, 200]])
    expect(await box()).toEqual([98, 98, 204, 104])

    await page.keyboard.press('v')
    await extension.stroke([[200, 100], [250, 150]])
    expect(await box()).toEqual([148, 148, 204, 104])
    // 右下のつまみ
    await extension.stroke([[350, 250], [450, 350]])
    expect(await box()).toEqual([148, 148, 304, 204])
    await page.getByRole('button', { name: await extension.message('color_blue') }).click()
    await expect(ink).toHaveAttribute('stroke', '#007AFF')
    await page.keyboard.press('Delete')
    await expect(page.locator('draw-and-save .mark')).toHaveCount(0)

    await page.keyboard.press('ControlOrMeta+z')
    await expect(ink).toHaveAttribute('stroke', '#007AFF')
    await page.keyboard.press('ControlOrMeta+z')
    await expect(ink).toHaveAttribute('stroke', '#FF3B30')
    await page.keyboard.press('ControlOrMeta+z')
    expect(await box()).toEqual([148, 148, 204, 104])
    await page.keyboard.press('ControlOrMeta+z')
    expect(await box()).toEqual([98, 98, 204, 104])

    // 選んだものの色は、次に描くものに引き継がない
    await page.keyboard.press('p')
    await extension.stroke([[100, 400], [200, 400]])
    expect(bands(decode(await extension.capture('png')), 150, INK)).toEqual([[98, 102], [198, 202], [398, 402]])
  })

  test('選択の道具のまま撮っても、枠は写らず、後から入った広告で続きがずれない', async ({ extension }) => {
    const { page } = extension
    // 2 枚目へ進むと、撮り終えた所に高さ 200px の広告が入る
    await extension.open(`<style>body{overflow-anchor:none}</style><div id="ad"></div>${stripes(4000)}
      <script>addEventListener('scroll',()=>{if(scrollY>300)ad.style.height='200px'})</script>`)
    await extension.startDrawing()
    const height = await page.evaluate(() => innerHeight)
    // 続きの位置を探す、画面の下端に重ねる
    await page.keyboard.press('s')
    await extension.stroke([[0, height - 60], [930, height - 1]])
    await page.keyboard.press('v')
    await page.mouse.click(500, height - 30)
    await expect(page.locator('draw-and-save .selection')).toBeVisible()
    const image = decode(await extension.capture('png'))
    expect(image.height).toBe(4000)
    const accent = [10, 105, 245]
    expect(bands(image, 500, accent)).toEqual([])
    // 暗くなった帯も、元の並びのまま続いている
    const wrong = Array.from({ length: 3000 }, (_, index) => 1000 + index).filter((y) =>
      pixel(image, 500, y).some((value, channel) => Math.abs(value - (dimmedStripe(y)[channel] ?? 0)) > 2),
    )
    expect(wrong.slice(0, 3)).toEqual([])
  })

  test('角の外側を掴むと回り、見えている場所で選べて、保存にもそのまま写る', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(700))
    await extension.startDrawing()
    await page.keyboard.press('r')
    await extension.stroke([[300, 280], [500, 320]])
    await page.keyboard.press('v')
    await page.mouse.click(400, 280)
    // 右下の角のすぐ外から、真ん中 (400, 300) のまわりに直角に回す
    await extension.stroke([[512, 332], [368, 412]])
    const selection = page.locator('draw-and-save .selection')
    const image = decode(await extension.capture('png'))
    expect(bands(image, 400, INK)).toEqual([[198, 202], [398, 402]])
    expect(bands(image, 320, INK)).toEqual([])

    // 元の場所では選べず、見えている場所では選べる
    await page.mouse.click(320, 280)
    await expect(selection).toHaveCount(0)
    await page.mouse.click(400, 200)
    await expect(selection).toBeVisible()
    await page.keyboard.press('ControlOrMeta+z')
    await page.mouse.click(320, 280)
    await expect(selection).toBeVisible()

    // Shift を押している間は 15 度刻み。14 度ほど回すと 15 度になる
    await page.keyboard.down('Shift')
    await extension.stroke([[512, 332], [501, 359]])
    await page.keyboard.up('Shift')
    const rotation = () => selection.evaluate((element: HTMLElement) => Number.parseFloat(element.style.rotate))
    expect(await rotation()).toBeCloseTo(Math.PI / 12)
  })

  test('文字と番号も、動かして大きさを変えられる', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(700))
    await extension.startDrawing()
    await page.keyboard.press('t')
    await page.mouse.click(300, 200)
    await page.keyboard.type('Hello')
    await page.keyboard.press('Escape')
    const text = page.locator('draw-and-save .text')
    const before = await text.boundingBox()
    await page.keyboard.press('v')
    await extension.stroke([[320, 200], [420, 260]])
    const moved = await text.boundingBox()
    expect(moved?.x).toBeCloseTo((before?.x ?? 0) + 100, 0)
    expect(moved?.y).toBeCloseTo((before?.y ?? 0) + 60, 0)
    await page.getByRole('button', { name: await extension.message('textSize', '5') }).click()
    expect((await text.boundingBox())?.height).toBeGreaterThan((before?.height ?? 0) * 2)
  })
})

test.describe('番号、スポットライト、ぼかし', () => {
  test('番号は、残っているものの続きから振る', async ({ extension }) => {
    const { page } = extension
    const counters = page.locator('draw-and-save .counter')
    await extension.open(white(700))
    await extension.startDrawing()
    await page.keyboard.press('n')
    for (const x of [100, 200, 300]) await page.mouse.click(x, 100)
    await expect(counters).toHaveText(['1', '2', '3'])
    await page.keyboard.press('ControlOrMeta+z')
    await page.mouse.click(400, 100)
    await expect(counters).toHaveText(['1', '2', '3'])
    await page.getByRole('button', { name: await extension.message('clear') }).click()
    await page.mouse.click(100, 100)
    await expect(counters).toHaveText(['1'])
  })

  test('スポットライトは、ページの端から端まで外側だけを一様に暗くする', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(4000))
    await extension.startDrawing()
    await page.keyboard.press('s')
    await page.mouse.move(100, 500)
    await page.mouse.down()
    await page.mouse.wheel(0, 500)
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(500)
    await page.mouse.move(600, 400)
    await page.mouse.up()
    const image = decode(await extension.capture('png'))
    expect(image).toMatchObject({ width: 1000, height: 4000 })
    const dark = [115, 115, 115]
    expect(bands(image, 50, dark)).toEqual([[0, 4000]])
    expect(bands(image, 300, dark)).toEqual([[0, 500], [900, 4000]])
    expect(bands(image, 300, [255, 255, 255])).toEqual([[500, 900]])
  })

  test('内側のスクロール領域でも、枠と中身が同じ暗さになる', async ({ extension }) => {
    const { page } = extension
    await extension.open(`<style>html,body{height:100%;margin:0}body{display:grid;grid:50px 1fr/200px 1fr}main{overflow:auto}</style>
      <header style="grid-column:1/3"></header><nav></nav><main><div style="height:3000px"></div></main>`)
    await extension.startDrawing()
    await page.keyboard.press('s')
    // 枠の側から引き始めても、中身のほうに付く
    await extension.stroke([[150, 300], [600, 400]])
    const image = decode(await extension.capture('png'))
    const dark = [115, 115, 115]
    expect(bands(image, 100, dark)).toEqual([[0, image.height]])
    expect(bands(image, 800, dark)).toEqual([[0, image.height]])
    expect(bands(image, 400, [255, 255, 255])).toEqual([[300, 400]])
  })

  for (const scale of [1, 1.5]) {
    test.describe(`倍率 ${scale}`, () => {
      test.use({ scale })
      test('ぼかしは、つなぎ目をまたいでもマスごとの 1 色だけになり、元の文字が残らない', async ({ extension }) => {
        const { page } = extension
        const text = '<p style="margin:0;white-space:nowrap;overflow:hidden">taro-8361 hunter2 090-1234-5678 secret@example.com</p>'
        await extension.open(`<style>body{margin:0;font:16px/24px sans-serif}</style>${text.repeat(100)}`)
        await extension.startDrawing()
        const height = await page.evaluate(() => innerHeight)
        await page.evaluate((y) => scrollTo(0, y), height / 2)
        await page.keyboard.press('m')
        // 最初の画面と 2 枚目のつなぎ目が、真ん中あたりに来る
        await extension.stroke([[0, 208], [320, 528]])
        const canvas = page.locator('draw-and-save canvas')
        await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => element.width)).toBe(20)

        const image = decode(await extension.capture('png'))
        const top = Math.round(height / 2 + 208)
        const colors = new Set<string>()
        for (let row = 0; row < 20; row++) {
          for (let column = 0; column < 20; column++) {
            // 四隅のマスは、角の丸みで欠ける
            if (row % 19 === 0 && column % 19 === 0) continue
            // 境目のにじみを避けて、マスの内側を見る
            const inside = [2, 5, 8, 11, 14].flatMap((dy) =>
              [2, 5, 8, 11, 14].map((dx) =>
                pixel(image, Math.floor((column * 16 + dx) * scale), Math.floor((top + row * 16 + dy) * scale)).join(),
              ),
            )
            expect(new Set(inside).size).toBe(1)
            colors.add(inside[0] ?? '')
          }
        }
        // 灰色で隠しただけでなく、下の色が入っている
        expect(colors.size).toBeGreaterThan(5)
      })
    })
  }

  test('スクロールした先で固定ヘッダーをぼかしても、保存した画像のヘッダーが隠れる', async ({ extension }) => {
    const { page } = extension
    await extension.open(`<style>body{margin:0}header{position:fixed;inset:0 0 auto;height:60px;background:#0f0}
      i{position:absolute;left:100px;top:20px;width:200px;height:20px;background:repeating-linear-gradient(90deg,#f00 0 2px,#00f 2px 4px)}</style>
      <header><i></i></header>${stripes(3000)}`)
    await extension.startDrawing()
    await page.evaluate(() => scrollTo(0, 1500))
    await page.keyboard.press('m')
    await extension.stroke([[90, 10], [310, 50]])
    const canvas = page.locator('draw-and-save canvas')
    await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => element.width)).toBeGreaterThan(0)
    // スクロールしても、ヘッダーと一緒に画面にとどまる
    await page.evaluate(() => scrollTo(0, 700))
    await expect.poll(async () => (await page.locator('draw-and-save .mosaic').boundingBox())?.y).toBeCloseTo(10, 0)
    const image = decode(await extension.capture('png'))
    for (const x of [200, 201, 202, 203]) expect([...bands(image, x, RED), ...bands(image, x, BLUE)]).toEqual([])
    expect(pixel(image, 50, 30)).toEqual(GREEN)
    expectStripes(image, { x: 200, from: 60 })
    // 撮影中はヘッダーと一緒に隠しているので、終わったら戻っていること
    await expect(canvas).toBeVisible()
  })

  for (const [name, left, right] of [
    ['貼りついた列に大きくかかる', 10, 240],
    ['貼りついた列に端だけかかる', 170, 600],
  ] as const) {
    test(`${name}ぼかしは、列とページのどちらの中身も隠したまま保存される`, async ({ extension }) => {
      const { page } = extension
      const secret = 'repeating-linear-gradient(90deg,#f00 0 2px,#00f 2px 4px)'
      await extension.open(`<style>body{margin:0;display:flex;align-items:flex-start;height:4000px}i{position:absolute;width:100%;height:40px;background:${secret}}</style>
        <nav style="position:sticky;top:0;width:200px;height:400px;background:#fff"><i style="top:100px"></i></nav>
        <main style="position:relative;flex:1;height:4000px"><i style="top:1600px"></i></main>`)
      await extension.startDrawing()
      await page.evaluate(() => scrollTo(0, 1500))
      await page.keyboard.press('m')
      await extension.stroke([[left, 95], [right, 145]])
      const image = decode(await extension.capture('png'))
      const exposed = (x: number) =>
        [x, x + 1, x + 2, x + 3].flatMap((column) => [...bands(image, column, RED), ...bands(image, column, BLUE)])
      // 列は先頭の画面に、ページの中身は元の位置に写る
      expect(exposed(left + 4)).toEqual([])
      expect(exposed(190)).toEqual([])
      expect(exposed(210)).toEqual([])
      expect(exposed(right - 8)).toEqual([])
      // 隠していない所は、そのまま写っている
      expect(exposed(900)).not.toEqual([])

      // ひとつのものとして消え、ひとつのものとして戻る
      const canvases = page.locator('draw-and-save canvas')
      await expect(canvases).toHaveCount(2)
      await page.keyboard.press('v')
      await page.mouse.click(190, 120)
      await page.keyboard.press('Delete')
      await expect(canvases).toHaveCount(0)
      await page.keyboard.press('ControlOrMeta+z')
      await expect(canvases).toHaveCount(2)
    })
  }

  for (const [name, html] of [
    ['画面いっぱいのダイアログ', `<div style="height:4000px"></div><div style="position:fixed;inset:0;z-index:9;background:#fff"><i></i></div>`],
    [
      '内側のスクロール領域に重ねた枠',
      `<main style="position:absolute;inset:0;overflow:auto"><div style="height:4000px"></div></main>
       <div style="position:absolute;inset:100px 200px auto;height:300px;background:#fff"><i></i></div>`,
    ],
  ] as const) {
    test(`${name}の中のぼかしは、保存しても中身を隠している`, async ({ extension }) => {
      const { page } = extension
      await extension.open(`<style>body{margin:0}i{position:absolute;left:100px;top:100px;width:200px;height:40px;
        background:repeating-linear-gradient(90deg,#f00 0 2px,#00f 2px 4px)}</style>${html}`)
      await extension.startDrawing()
      await page.evaluate(() => (document.querySelector('main') ?? document.documentElement).scrollTo(0, 1000))
      const box = await page.locator('i').boundingBox()
      if (!box) throw new Error('no box')
      await page.keyboard.press('m')
      await extension.stroke([[box.x - 5, box.y - 5], [box.x + 205, box.y + 45]])
      const image = decode(await extension.capture('png'))
      const exposed = [0, 1, 2, 3].flatMap((x) => [...bands(image, box.x + 100 + x, RED), ...bands(image, box.x + 100 + x, BLUE)])
      expect(exposed).toEqual([])
    })
  }

  test('四角、ぼかし、スポットライトの角は、保存しても丸い', async ({ extension }) => {
    const { page } = extension
    await extension.open(`<style>body{margin:0}</style><div style="height:700px;background:#0f0"></div>`)
    await extension.startDrawing()
    await page.keyboard.press('r')
    await extension.stroke([[100, 100], [200, 160]])
    await page.keyboard.press('m')
    await page.waitForTimeout(600)
    await extension.stroke([[300, 100], [400, 160]])
    // ぼかしの色が下と同じだと形が分からないので、描いたあとでページの色を変える
    await page.evaluate(() => document.querySelector('div')?.style.setProperty('background', '#fff'))
    await page.keyboard.press('s')
    await extension.stroke([[500, 100], [600, 160]])
    const image = decode(await extension.capture('png'))
    const outside = pixel(image, 700, 130)
    for (const left of [100, 300, 500]) {
      // 半径 8 の角では、頂点から 1px 内側はまだ外。辺の途中なら中に入っている
      // 四角の線は、頂点の外へ太さの半分だけはみ出す
      const inset = left === 100 ? -1 : 1
      for (const x of [left + inset, left + 99 - inset]) {
        for (const y of [100 + inset, 159 - inset]) expect(pixel(image, x, y)).toEqual(outside)
      }
      expect(pixel(image, left + 1, 130)).not.toEqual(outside)
      expect(pixel(image, left + 50, 101)).not.toEqual(outside)
    }
  })

  test('貼りついた列にまたがるぼかしは、継ぎ目の角からも中身が見えない', async ({ extension }) => {
    const { page } = extension
    await extension.open(`<style>body{margin:0;display:flex;align-items:flex-start;height:4000px;background:#fff}</style>
      <nav style="position:sticky;top:0;width:200px;height:400px;background:#f00"></nav>
      <main style="flex:1;height:4000px;background:#00f"></main>`)
    await extension.startDrawing()
    await page.evaluate(() => scrollTo(0, 1500))
    await page.keyboard.press('m')
    await page.waitForTimeout(600)
    await extension.stroke([[100, 100], [300, 160]])
    // 塗った色と見分けられるように、あとで色を入れ替える
    await page.evaluate(() => {
      document.querySelector('nav')?.style.setProperty('background', '#0f0')
      document.querySelector('main')?.style.setProperty('background', '#0f0')
    })
    const image = decode(await extension.capture('png'))
    for (const y of [100, 101, 158, 159]) {
      expect(pixel(image, 199, y)).not.toEqual(GREEN)
      expect(pixel(image, 200, y + 1500)).not.toEqual(GREEN)
    }
    // 外側の角は丸い
    expect(pixel(image, 101, 101)).toEqual(GREEN)
    expect(pixel(image, 298, 1601)).toEqual(GREEN)
  })

  test('回したぼかしは、貼りついた列にまたがっていても、隠した所を隠したまま保存される', async ({ extension }) => {
    const { page } = extension
    await extension.open(`<style>body{margin:0;display:flex;align-items:flex-start;height:4000px}
      .secret{background:repeating-linear-gradient(90deg,#f00 0 2px,#00f 2px 4px)}</style>
      <nav class="secret" style="position:sticky;top:0;width:200px;height:400px"></nav>
      <main class="secret" style="flex:1;height:4000px"></main>`)
    await extension.startDrawing()
    await page.evaluate(() => scrollTo(0, 1500))
    await page.keyboard.press('m')
    await extension.stroke([[100, 180], [300, 220]])
    await page.keyboard.press('v')
    await page.mouse.click(150, 200)
    // 真ん中 (200, 200) のまわりに 45 度回す
    await extension.stroke([[312, 232], [257, 302]])
    const covered = page.locator('draw-and-save .mosaic').first()
    expect(await covered.evaluate((element: HTMLElement) => element.style.clipPath)).toContain('path')
    const image = decode(await extension.capture('png'))
    const exposed = (x: number, y: number) =>
      [0, 1, 2, 3].flatMap((column) => [...bands(image, x + column, RED), ...bands(image, x + column, BLUE)]).filter(([from, to]) => from < y + 8 && to > y - 8)
    // 回したぼかしの線上。列は先頭の画面に、ページの中身は元の位置に写る
    expect(exposed(150, 150)).toEqual([])
    expect(exposed(245, 1745)).toEqual([])
    expect(exposed(600, 1745)).not.toEqual([])
  })

  test('回したスポットライトは、回した形に明るくなる', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(700))
    await extension.startDrawing()
    await page.keyboard.press('s')
    await extension.stroke([[300, 280], [500, 320]])
    await page.keyboard.press('v')
    await page.mouse.click(400, 300)
    await extension.stroke([[512, 332], [368, 412]])
    const image = decode(await extension.capture('png'))
    expect(bands(image, 400, [255, 255, 255])).toEqual([[200, 400]])
    expect(bands(image, 320, [255, 255, 255])).toEqual([])
  })

  test('動かしたぼかしは、動かした先の色になり、上に重ねたものの色は拾わない', async ({ extension }) => {
    const { page } = extension
    await extension.open(`<style>body{margin:0}p{margin:0;height:300px}</style><p style="background:#00f"></p><p style="background:#0f0"></p>`)
    await extension.startDrawing()
    await page.keyboard.press('r')
    await extension.stroke([[150, 120], [250, 180]])
    // 線の太さの分だけかかる
    await extension.stroke([[100, 200], [300, 260]])
    await page.keyboard.press('m')
    // 色が届く前に引くと、待っている間の枠の色がわずかに混ざる
    await page.waitForTimeout(600)
    await extension.stroke([[100, 100], [300, 200]])
    const first = () =>
      page.locator('draw-and-save canvas').evaluate((element: HTMLCanvasElement) => {
        if (element.width === 0) return []
        const { data } = element.getContext('2d')?.getImageData(0, 0, element.width, element.height) ?? {}
        return [...new Set(Array.from({ length: (data?.length ?? 0) / 4 }, (_, i) => data?.slice(i * 4, i * 4 + 3).join()))]
      })
    await expect.poll(first).toEqual(['0,0,255'])
    await page.keyboard.press('v')
    await extension.stroke([[200, 150], [200, 450]])
    await expect.poll(first).toEqual(['0,255,0'])
  })

  test('色を読み取り終わる前に保存しても、元の文字は写らない', async ({ extension }) => {
    const { page } = extension
    await extension.open(`<style>body{margin:0;background:repeating-linear-gradient(90deg,#f00 0 2px,#00f 2px 4px)}</style>
      <div style="height:1500px"></div>`)
    await extension.startDrawing()
    await slowDownReading(extension, 4000, 1)
    await page.keyboard.press('m')
    await extension.stroke([[100, 100], [300, 140]])
    const element = page.locator('draw-and-save .mosaic')
    await expect(element).toHaveClass(/pending/)
    const image = decode(await extension.capture('png'))
    for (const x of [200, 201, 202, 203]) {
      const original = [...bands(image, x, RED), ...bands(image, x, BLUE)]
      expect(original.filter(([from, to]) => from < 139 && to > 101)).toEqual([])
      expect(original).not.toEqual([])
    }
  })

  for (const { name, key, stroke, wait = 600 } of [
    { name: '何もない所', key: 'm', stroke: null },
    { name: '道具を選んだ直後', key: 'm', stroke: null, wait: 0 },
    { name: '前のぼかしの隣', key: 'm', stroke: [[100, 60], [400, 98]] },
    { name: '線の下', key: 'p', stroke: [[80, 150], [420, 150]] },
    { name: 'スポットライトの外', key: 's', stroke: [[500, 300], [600, 400]] },
  ] satisfies { name: string; key: string; stroke: [number, number][] | null; wait?: number }[]) {
    test(`${name}でぼかしを引いて離しても、何も消えず、下の色だけになる`, async ({ extension }) => {
      const { page } = extension
      await extension.open(`<style>body{margin:0}</style><div style="height:700px;background:rgb(40,160,200)"></div>`)
      await extension.startDrawing()
      await page.keyboard.press(key)
      if (stroke) await extension.stroke(stroke)
      await page.waitForTimeout(600)
      await slowDownReading(extension, 250)
      // 見えているものが途中で消えたり灰色に戻ったりしないかを、毎フレーム見る
      await page.evaluate(() => {
        const seen = new Set<Element>()
        const lost: string[] = []
        Object.assign(globalThis, { lost })
        const watch = () => {
          const marks = document.querySelector('draw-and-save')?.shadowRoot?.querySelectorAll('.mark, .dim') ?? []
          for (const mark of marks) {
            // 色が届くまでは、枠だけが見えている
            const isPending = mark.classList.contains('pending')
            const isGray = mark.querySelector('canvas')?.width === 0 && !isPending
            const isVisible = getComputedStyle(mark).visibility === 'visible' && !isGray
            if (!isVisible || (isPending && seen.has(mark))) lost.push(mark.outerHTML.slice(0, 80))
            if (!isPending) seen.add(mark)
          }
          requestAnimationFrame(watch)
        }
        watch()
      })
      await page.keyboard.press('m')
      await page.mouse.move(100, 100)
      await page.waitForTimeout(wait)
      await extension.stroke([[100, 100], [400, 200]])
      await page.waitForTimeout(1000)
      expect(await page.evaluate((): unknown => Reflect.get(globalThis, 'lost'))).toEqual([])
      const colors = await page.locator('draw-and-save canvas').last().evaluate((canvas: HTMLCanvasElement) => {
        const { data = [] } = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height) ?? {}
        return [...data]
      })
      expect(colors.length).toBeGreaterThan(0)
      // 幕の暗さを戻すときの端数と、色を待つ間の枠の分は許す。線の色が混ざれば 50 ほどずれる
      const expected = [40, 160, 200, 255]
      expect(colors.filter((value, index) => Math.abs(value - (expected[index % 4] ?? 0)) > 16)).toEqual([])
    })
  }

  test('ぼかしは引いている間から中身を隠し、離しても画面を読み直さない', async ({ extension }) => {
    const { page, worker } = extension
    await extension.open(`<style>body{margin:0}</style><div style="height:700px;background:#0f0"></div>`)
    await extension.startDrawing()
    await worker.evaluate(() => {
      const original = chrome.tabs.captureVisibleTab.bind(chrome.tabs)
      Object.assign(globalThis, { shots: 0 })
      Object.assign(chrome.tabs, {
        captureVisibleTab: (windowId: number, options: chrome.extensionTypes.ImageDetails) => {
          Object.assign(globalThis, { shots: Reflect.get(globalThis, 'shots') + 1 })
          return original(windowId, options)
        },
      })
    })
    const shots = () => worker.evaluate((): unknown => Reflect.get(globalThis, 'shots'))
    const color = () =>
      page.locator('draw-and-save canvas').evaluate((element: HTMLCanvasElement) =>
        element.width > 0 ? element.getContext('2d')?.getImageData(0, 0, 1, 1).data.slice(0, 3).join() : '',
      )
    await page.keyboard.press('m')
    await page.mouse.move(100, 100)
    // 先読みが終わってから引く
    await expect.poll(shots).toBe(1)
    await page.waitForTimeout(300)
    await page.mouse.down()
    await page.mouse.move(200, 150)
    await expect.poll(color).toBe('0,255,0')
    await page.mouse.move(400, 300, { steps: 5 })
    expect(await color()).toBe('0,255,0')
    expect(await page.locator('draw-and-save .mosaic').boundingBox()).toEqual({ x: 100, y: 100, width: 300, height: 200 })
    await page.mouse.up()
    expect(await color()).toBe('0,255,0')
    await page.waitForTimeout(300)
    expect(await shots()).toBe(1)
  })

  test('続けて引いたぼかしは、どれも下の色になる', async ({ extension }) => {
    const { page } = extension
    const expected = ['255,0,0', '0,255,0', '0,0,255', '255,255,0', '0,255,255']
    await extension.open(`<style>body{margin:0}p{margin:0;height:100px}</style>
      ${expected.map((color) => `<p style="background:rgb(${color})"></p>`).join('')}`)
    await extension.startDrawing()
    await page.keyboard.press('m')
    // Chrome は 1 秒に 2 回までしか撮らせないので、3 つ目からは待たされて重なる
    for (const y of [10, 110, 210, 310, 410]) await extension.stroke([[100, y], [300, y + 80]])
    const colors = () =>
      page.locator('draw-and-save canvas').evaluateAll((elements: HTMLCanvasElement[]) =>
        // 端のマスには、隣の色も混ざる
        // 色を待つ間の枠の分だけ、わずかにずれることがある
        elements.map((element) =>
          [...(element.getContext('2d')?.getImageData(1, 1, 1, 1).data.slice(0, 3) ?? [])]
            .map((value) => (value > 235 ? 255 : value < 20 ? 0 : value))
            .join(),
        ),
      )
    await expect.poll(colors, { timeout: 10_000 }).toEqual(expected)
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

  test('ダブルクリックで、色と大きさと位置を変えずに書き直せる', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(700))
    await extension.startDrawing()
    await page.keyboard.press('t')
    await page.getByRole('button', { name: await extension.message('color_blue') }).click()
    await page.mouse.click(300, 200)
    await page.keyboard.type('Helo')
    await page.keyboard.press('Escape')
    // 次に描くものの色を変えても、書き直す文字には移らない
    await page.keyboard.press('p')
    await page.getByRole('button', { name: await extension.message('color_green') }).click()

    const text = page.locator('draw-and-save div.text')
    const editor = page.locator('draw-and-save textarea')
    const look = async () => {
      const { x, y, height } = (await text.boundingBox()) ?? {}
      return { x, y, height, color: await text.evaluate((element) => getComputedStyle(element).color) }
    }
    const before = await look()
    await page.keyboard.press('v')
    await page.mouse.dblclick(320, 200)
    await expect(editor).toBeFocused()
    await expect(text).toBeHidden()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('Hello v2')
    await page.keyboard.press('Escape')
    await expect(text).toHaveText('Hello v2')
    expect(await look()).toEqual(before)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(text).toHaveText('Helo')

    // 変えずに確定しても、履歴は増えない
    await page.mouse.dblclick(320, 200)
    await page.keyboard.press('Escape')
    await expect(text).toBeVisible()
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect(text).toHaveText('Hello v2')

    // ページを押しても確定し、空にすると消える
    await page.mouse.dblclick(320, 200)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    await page.mouse.click(600, 500)
    await expect(editor).toHaveCount(0)
    await expect(text).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+z')
    await expect(text).toHaveText('Hello v2')
    await expect(text).toBeVisible()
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

  const tall = '<div style="height:4000px"></div>'
  for (const [name, html] of [
    // body の overflow はページ全体のものになり、body 自身は動かない
    ['body に overflow を付けたページ', `<style>html,body{height:100%;margin:0}body{overflow-x:hidden}</style>${tall}`],
    [
      'shadow DOM の中がスクロールするページ',
      `<style>html,body{height:100%;margin:0}</style><x-app style="display:block;height:100%"><template shadowrootmode="open">
       <main style="height:100%;overflow:auto">${tall}</main></template></x-app>`,
    ],
  ] as const) {
    test(`描く道具のまま、${name}をホイールで動かせる`, async ({ extension }) => {
      const { page } = extension
      await extension.open(html)
      await extension.startDrawing()
      await page.mouse.move(500, 300)
      await page.mouse.wheel(0, 500)
      const top = () => page.evaluate(() => document.querySelector('x-app')?.shadowRoot?.querySelector('main')?.scrollTop ?? scrollY)
      await expect.poll(top).toBe(500)
    })
  }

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
      .poll(async () => (await page.locator('draw-and-save .viewport .mark path').first().boundingBox())?.y)
      .toBeCloseTo(198, 0)

    const image = decode(await extension.capture('png'))
    expect(image.height).toBe(5050)
    expect(bands(image, 500, INK)).toEqual([[1798, 1802]])
    expect(bands(image, 150, INK)).toEqual([[198, 202], [398, 402]])
    expect(bands(image, 250, INK)).toEqual([[198, 202], [398, 402]])
    expectStripes(image, { x: 800, from: 50, origin: 50 })
  })

  test('ページの 1 文字キーを奪わず、選択の道具の間はページに触れる', async ({ extension }) => {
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

  test('ツールバーから形式を選んで保存でき、進み具合は popup に出る', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(1000, '<style>body{border-top:10px solid #f00}</style>'))
    await extension.startDrawing()
    await page.getByRole('button', { name: await extension.message('save'), exact: true }).click()
    await page.getByRole('button', { name: 'PNG' }).click()
    const image = decode(await extension.saved(await extension.attachPopup()))
    expect(pixel(image, 5, 5)).toEqual(RED)
    await expect(page.locator('draw-and-save .note')).toHaveCount(0)
  })

  test('popup を開けないブラウザーでも保存でき、結果や失敗の理由がツールバーに出る', async ({ extension }) => {
    const { page } = extension
    await extension.open(white(1000))
    await extension.startDrawing()
    await extension.worker.evaluate(() => {
      chrome.action.openPopup = () => Promise.reject(new Error('unsupported'))
    })
    const save = async (name: string) => {
      await page.getByRole('button', { name: await extension.message('save'), exact: true }).click()
      await page.getByRole('button', { name }).click()
    }
    const note = page.locator('draw-and-save .note')
    await save('PDF')
    await expect(note).toHaveText(await extension.message('saved'), { timeout: 20_000 })
    expect(extension.downloadNames()).toEqual([expect.stringMatching(/\.pdf$/)])

    await extension.worker.evaluate(() => {
      chrome.tabs.captureVisibleTab = () => Promise.reject(new Error('broken'))
    })
    await save('PNG')
    await expect(note).toHaveText(await extension.message('errorUnknown'), { timeout: 20_000 })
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
    expect(box?.x).toBeCloseTo(12, 0)
    expect(box?.y).toBeCloseTo(12, 0)
    await expect(page.locator('draw-and-save .mark')).toHaveCount(0)
  })
})
