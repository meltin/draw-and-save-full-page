import { expect, test } from './extension.ts'
import { decodePng, expectStripes, type Image, pixel, stripes } from './pixels.ts'

const RED = [255, 0, 0]
const GREEN = [0, 255, 0]
const BLUE = [0, 0, 255]

/** 列 x で、その色が続く範囲をすべて返す。 */
function bands(image: Image, x: number, color: number[]): [number, number][] {
  const found: [number, number][] = []
  for (let y = 0; y < image.height; y++) {
    if (pixel(image, x, y).join() !== color.join()) continue
    const last = found.at(-1)
    if (last && last[1] === y) last[1] = y + 1
    else found.push([y, y + 1])
  }
  return found
}

const redSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300"><rect width="600" height="300" fill="#f00"/></svg>'
const snapshot = () => ({ html: document.documentElement.outerHTML, scrollY })
const animationStates = () => document.getAnimations().map(({ playState }) => playState)

const decode = ([file]: Buffer[]) => decodePng(file ?? Buffer.alloc(0))

test.describe('画面に貼りつく要素', () => {
  test('固定ヘッダーは最初、固定フッターは最後にだけ写る', async ({ extension }) => {
    await extension.open(`${stripes(4000)}
      <header style="position:fixed;top:0;left:0;right:0;height:50px;background:#f00"></header>
      <footer style="position:fixed;bottom:0;left:0;right:0;height:40px;background:#0f0"></footer>`)
    const image = decode(await extension.capture('png'))
    expect(image.height).toBe(4000)
    expect(bands(image, 5, RED)).toEqual([[0, 50]])
    expect(bands(image, 5, GREEN)).toEqual([[3960, 4000]])
    expectStripes(image, { from: 50, to: 3960 })
  })

  test('画面よりわずかに長いだけのページでも、ヘッダーが欠けない', async ({ extension }) => {
    await extension.open(`${stripes(740)}
      <header style="position:fixed;top:0;left:0;right:0;height:50px;background:#f00"></header>`)
    const image = decode(await extension.capture('png'))
    expect(image.height).toBe(740)
    expect(bands(image, 5, RED)).toEqual([[0, 50]])
    expectStripes(image, { from: 50 })
  })

  test('sticky は本来の位置に 1 回だけ写る', async ({ extension }) => {
    await extension.open(`${stripes(2000)}
      <div style="position:sticky;top:0;height:60px;background:#f00"></div>
      <div style="height:2000px;background:#fff"></div>`)
    const image = decode(await extension.capture('png'))
    expect(bands(image, 5, RED)).toEqual([[2000, 2060]])
    expectStripes(image, { to: 2000 })
  })

  test('下に貼りつく sticky のバーは、本来の位置に 1 回だけ写る', async ({ extension }) => {
    await extension.open(`${stripes(3000)}<div style="position:sticky;bottom:0;height:60px;background:#f00"></div>`)
    const image = decode(await extension.capture('png'))
    expect(bands(image, 5, RED)).toEqual([[3000, 3060]])
    expectStripes(image, { to: 3000 })
  })

  test('末尾に寄せた縦長の sticky の列は、ページが伸びても先頭に 1 回だけ写る', async ({ extension }) => {
    await extension.open(`<body style="margin:0"><div style="display:flex">
      <div id="feed" style="width:500px;height:3000px;background:#00f"></div>
      <div style="position:sticky;bottom:10px;align-self:flex-end;width:300px;height:1100px;background:#f00"></div></div>
      <script>addEventListener('scroll',()=>{if(scrollY>1500)feed.style.height='6000px'})</script>`)
    const image = decode(await extension.capture('png'))
    expect(image.height).toBe(6000)
    expect(bands(image, 600, RED)).toEqual([[0, 1100]])
    expect(await extension.page.evaluate(() => document.querySelectorAll('[style=""]').length)).toBe(0)
  })

  test('縦に長い固定の列は最初の画面に写る', async ({ extension }) => {
    await extension.open(`${stripes(3000)}
      <nav style="position:fixed;top:100px;right:0;width:200px;height:1200px;background:#f00"></nav>`)
    const image = decode(await extension.capture('png'))
    const [first, ...rest] = bands(image, 900, RED)
    expect(first?.[0]).toBe(100)
    expect(rest).toEqual([])
    expectStripes(image)
  })

  test('スクロールの途中で固定に変わるヘッダーも、繰り返し写らない', async ({ extension }) => {
    await extension.open(`<style>#bar{height:50px;background:#f00;width:100%}#bar.stuck{position:fixed;top:0;transition:opacity 1s}</style>
      ${stripes(1000)}<div style="height:60px"><div id="bar"></div></div><div style="height:3000px;background:#fff"></div>
      <script>addEventListener('scroll',()=>bar.classList.toggle('stuck',scrollY>1000))</script>`)
    const image = decode(await extension.capture('png'))
    expect(bands(image, 5, RED)).toEqual([[1000, 1050]])
  })

  test('shadow DOM の中の固定要素も隠す', async ({ extension }) => {
    await extension.open(`${stripes(3000)}<div id="host"></div><script>
      host.attachShadow({mode:'closed'}).innerHTML='<div style="position:fixed;top:0;left:0;width:100%;height:30px;background:#f00"></div>'</script>`)
    const image = decode(await extension.capture('png'))
    expect(bands(image, 5, RED)).toEqual([[0, 30]])
  })

  test('画面いっぱいの固定背景は全体に残り、transform の中の fixed は消さない', async ({ extension }) => {
    await extension.open(`<body style="margin:0"><div style="position:fixed;inset:0;z-index:-1;background:#00f"></div>
      <div style="transform:translateX(0);height:3000px"><div style="position:fixed;top:2000px;height:50px;width:100%;background:#f00"></div></div>`)
    const image = decode(await extension.capture('png'))
    expect(image.height).toBe(3000)
    expect(bands(image, 5, RED)).toEqual([[2000, 2050]])
    expect(bands(image, 5, BLUE)).toEqual([
      [0, 2000],
      [2050, 3000],
    ])
  })
})

test.describe('スクロールの癖', () => {
  test('smooth スクロールと scroll-snap があってもずれない', async ({ extension }) => {
    await extension.open(`<style>html{scroll-behavior:smooth;scroll-snap-type:y mandatory}section{scroll-snap-align:start;height:500px}</style>
      <div style="position:absolute;inset:0 0 auto 0;pointer-events:none">${'<section></section>'.repeat(8)}</div>${stripes(4000)}`)
    const image = decode(await extension.capture('png'))
    expect(image.height).toBe(4000)
    expectStripes(image)
  })

  test('内側のスクロール領域を、まわりの枠ごと伸ばす', async ({ extension }) => {
    await extension.open(`<style>html,body{height:100%}body{display:grid;grid:50px 1fr 40px/200px 1fr}main{overflow:auto}</style>
      <header style="grid-column:1/3;background:#f00"></header><nav style="background:#00f"></nav>
      <main tabindex="0">${stripes(5000)}</main><footer style="grid-column:1/3;background:#0f0"></footer>`)
    const image = decode(await extension.capture('png'))
    expect(image).toMatchObject({ width: 1000, height: 5090 })
    expect(bands(image, 300, RED)).toEqual([[0, 50]])
    expect(bands(image, 300, GREEN)).toEqual([[5050, 5090]])
    expect(bands(image, 5, BLUE)).toEqual([[50, 5050]])
    expectStripes(image, { x: 300, from: 50, to: 5050, origin: 50 })
  })

  test('下端に近づくと伸びるページは、「ここまでで保存」で止められる', async ({ extension }) => {
    await extension.open(`${stripes(3000)}<script>
      addEventListener('scroll',()=>{if(scrollY+innerHeight>document.body.scrollHeight-1500)
        document.body.insertAdjacentHTML('beforeend','<div style="height:2000px;background:#fff"></div>')})</script>`)
    const popup = await extension.openPopup()
    await popup.click('png')
    await extension.page.waitForFunction(() => scrollY > 3500, undefined, { timeout: 30_000 })
    await popup.click('stop')
    const image = decode(await extension.saved(popup))
    expect(image.height).toBeGreaterThan(3500)
    expectStripes(image, { to: 3000 })
  })
})

test.describe('遅れて現れるもの', () => {
  test('近づいてから読み込まれる画像を待ち、伸びた高さのとおりに写す', async ({ extension }) => {
    await extension.page.route('**/*.svg', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 700))
      await route.fulfill({ contentType: 'image/svg+xml', body: redSvg })
    })
    await extension.open(`<body style="margin:0">${Array.from(
      { length: 8 },
      (_, index) => `<div style="height:400px;background:#fff"></div><img data-src="/${index}.svg" style="display:block">`,
    ).join('')}<div style="height:100px;background:#0f0"></div><script>
      const io=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){e.target.src=e.target.dataset.src;io.unobserve(e.target)}}))
      document.querySelectorAll('img').forEach(i=>io.observe(i))</script>`)
    const image = decode(await extension.capture('png'))
    expect(image.height).toBe(5700)
    expect(bands(image, 5, RED)).toEqual(
      Array.from({ length: 8 }, (_, index) => [index * 700 + 400, index * 700 + 700]),
    )
    expect(bands(image, 5, GREEN)).toEqual([[5600, 5700]])
  })

  test('撮り終えた所に後から広告が入っても、続きが重複も欠落もしない', async ({ extension }) => {
    await extension.open(`<style>body{overflow-anchor:none}</style><div id="ad"></div>${stripes(6000)}<script>
      addEventListener('scroll',()=>{if(scrollY>1500)ad.style.height='137px'})</script>`)
    const image = decode(await extension.capture('png'))
    expect(image.height).toBe(6000)
    expectStripes(image)
  })

  test('画面に入ると現れるアニメーションは、終わった姿で写る', async ({ extension }) => {
    await extension.open(`<style>body{margin:0}.box{height:300px;margin:0 0 300px;opacity:0;background:#f00;transition:opacity 1.5s}
      .box.in{opacity:1}@keyframes spin{from{margin-left:0}to{margin-left:300px}}.spin{height:20px;width:20px;background:#00f;animation:spin 1s infinite}</style>
      ${'<div class="box"></div>'.repeat(6)}<div class="spin"></div><script>
      const io=new IntersectionObserver(es=>es.forEach(e=>e.isIntersecting&&e.target.classList.add('in')))
      document.querySelectorAll('.box').forEach(i=>io.observe(i))</script>`)
    const image = decode(await extension.capture('png'))
    expect(bands(image, 500, RED)).toEqual(
      Array.from({ length: 6 }, (_, index) => [index * 600, index * 600 + 300]),
    )
    expect(await extension.page.evaluate(animationStates)).toEqual(['running'])
  })
})

test.describe('後始末と中止', () => {
  const page = `${stripes(5000)}
    <header style="position: fixed; top: 0px; width: 100%; height: 50px; opacity: 0.5 !important;"></header>
    <div style="position:sticky;bottom:0">sticky</div><footer class="f">f</footer>
    <style>.f{position:fixed;bottom:0}html{background-attachment:fixed}</style>`

  test('撮影後は、スクロール位置も要素の指定も元どおり', async ({ extension }) => {
    await extension.open(page)
    await extension.page.evaluate(() => scrollTo(0, 1234))
    const before = await extension.page.evaluate(snapshot)
    await extension.capture('png')
    expect(await extension.page.evaluate(snapshot)).toEqual(before)
  })

  test('インラインの style を禁じる CSP のページでも、撮れて元に戻る', async ({ extension }) => {
    const nonce = `<meta http-equiv="Content-Security-Policy" content="style-src 'nonce-x'">`
    await extension.open(`${nonce}<style nonce="x">body{margin:0;height:3000px;background:#00f}
      header{position:fixed;top:0;width:100%;height:50px;background:#f00}</style><header></header>`)
    const before = await extension.page.evaluate(snapshot)
    const image = decode(await extension.capture('png'))
    expect(bands(image, 5, RED)).toEqual([[0, 50]])
    expect(bands(image, 5, BLUE)).toEqual([[50, 3000]])
    expect(await extension.page.evaluate(snapshot)).toEqual(before)
  })

  test('続けて 2 回撮れる', async ({ extension }) => {
    await extension.open(stripes(1500))
    const popup = await extension.openPopup()
    await popup.click('png')
    await extension.saved(popup)
    await popup.click('pdf')
    await expect.poll(extension.downloadNames, { timeout: 20_000 }).toHaveLength(2)
  })

  test('別のタブに切り替わったら中止して、ページを戻す', async ({ extension }) => {
    await extension.open(page)
    const before = await extension.page.evaluate(snapshot)
    const popup = await extension.openPopup()
    await popup.click('png')
    await extension.page.waitForFunction(() => scrollY > 1000)
    await extension.worker.evaluate(async () => void (await chrome.tabs.create({ url: 'about:blank', active: true })))
    await expect.poll(() => extension.page.evaluate(snapshot), { timeout: 20_000 }).toEqual(before)
    await extension.expectStatus('errorTabChanged')
  })

  test('Chrome が許さないページでは、撮れないと伝える', async ({ extension }) => {
    await extension.page.goto('chrome://version/')
    const popup = await extension.openPopup()
    await popup.click('png')
    await extension.expectFailure(popup, 'errorRestricted')
  })
})
