import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test as base, type CDPSession, chromium, expect, type Page, type Worker } from '@playwright/test'
import type { ErrorKey, Format } from '../src/messages.ts'

const extensionPath = path.resolve(import.meta.dirname, '../dist')
export const origin = 'http://fixture.test'

type Evaluation = { result?: { result?: { value?: unknown } } }

/** 本物の popup。Playwright からはページとして見えないので、CDP で直接つなぐ。 */
class Popup {
  #nextId = 1
  readonly #browser: CDPSession
  readonly #sessionId: string

  constructor(browser: CDPSession, sessionId: string) {
    this.#browser = browser
    this.#sessionId = sessionId
  }

  async evaluate(expression: string): Promise<unknown> {
    const id = this.#nextId++
    const reply = new Promise<Evaluation>((resolve) => {
      const listener = ({ sessionId, message }: { sessionId: string; message: string }) => {
        const parsed: Evaluation & { id?: number } = JSON.parse(message)
        if (sessionId !== this.#sessionId || parsed.id !== id) return
        this.#browser.off('Target.receivedMessageFromTarget', listener)
        resolve(parsed)
      }
      this.#browser.on('Target.receivedMessageFromTarget', listener)
    })
    await this.#browser.send('Target.sendMessageToTarget', {
      sessionId: this.#sessionId,
      message: JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression } }),
    })
    return (await reply).result?.result?.value
  }

  click = (id: 'draw' | 'png' | 'pdf' | 'stop') => this.evaluate(`document.querySelector('#${id}').click()`)
  note = () => this.evaluate(`document.querySelector('#note').textContent.trim()`)
}

export class Extension {
  readonly page: Page
  readonly worker: Worker
  readonly #browser: CDPSession
  readonly #downloads: string
  readonly #completed: string[] = []

  constructor(page: Page, worker: Worker, browser: CDPSession, downloads: string) {
    this.page = page
    this.worker = worker
    this.#browser = browser
    this.#downloads = downloads
    const names = new Map<string, string>()
    browser.on('Browser.downloadWillBegin', ({ guid, suggestedFilename }) => names.set(guid, suggestedFilename))
    browser.on('Browser.downloadProgress', ({ guid, state }) => {
      if (state === 'completed') this.#completed.push(names.get(guid) ?? '')
    })
  }

  async open(html: string): Promise<void> {
    await this.page.route(`${origin}/`, (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><title>テスト/ページ</title>${html}` }),
    )
    await this.page.goto(`${origin}/`)
    await this.page.bringToFront()
  }

  /** ツールバーのボタンを押したのと同じ操作。これで activeTab が付く。 */
  async openPopup(): Promise<Popup> {
    const id = new URL(this.worker.url()).host
    const tabs = await this.#browser.send('Target.getTargets', { filter: [{ type: 'tab' }] })
    const tab = tabs.targetInfos.find(({ url }) => url === this.page.url())
    if (!tab) throw new Error('tab not found')
    await this.#browser.send('Extensions.triggerAction', { id, targetId: tab.targetId })
    return this.attachPopup()
  }

  async popupTarget(): Promise<string> {
    const { targetInfos } = await this.#browser.send('Target.getTargets')
    return targetInfos.find(({ url }) => url.endsWith('/popup.html'))?.targetId ?? ''
  }

  async attachPopup(): Promise<Popup> {
    await expect.poll(() => this.popupTarget()).not.toBe('')
    const { sessionId } = await this.#browser.send('Target.attachToTarget', { targetId: await this.popupTarget() })
    const popup = new Popup(this.#browser, sessionId)
    await expect.poll(() => popup.evaluate('document.readyState')).toBe('complete')
    return popup
  }

  message = (key: string, ...values: string[]) =>
    this.worker.evaluate(([name = '', ...rest]) => chrome.i18n.getMessage(name, rest), [key, ...values])

  async capture(format: Format, files = 1): Promise<Buffer[]> {
    const popup = await this.openPopup()
    await popup.click(format)
    return this.saved(popup, files)
  }

  async saved(popup: Popup, files = 1): Promise<Buffer[]> {
    const expected = files === 1 ? await this.message('saved') : await this.message('savedFiles', String(files))
    await expect.poll(() => popup.note(), { timeout: 80_000 }).toBe(expected)
    await expect.poll(() => this.#completed.length).toBe(files)
    return this.#completed
      .toSorted((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .map((name) => readFileSync(path.join(this.#downloads, name)))
  }

  async expectFailure(popup: Popup, error: ErrorKey): Promise<void> {
    const expected = await this.message(error)
    expect(expected).not.toBe('')
    await expect.poll(() => popup.note(), { timeout: 20_000 }).toBe(expected)
    expect(this.#completed).toEqual([])
  }

  /** 拡張の画面で読み込み直したのと同じ操作。開いているページには、前のスクリプトが残る。 */
  async reload(): Promise<void> {
    await this.#browser.send('Extensions.loadUnpacked', { path: extensionPath })
    await this.page.bringToFront()
  }

  /** popup から描き始める。popup は自分で閉じる。 */
  async startDrawing(): Promise<void> {
    const popup = await this.openPopup()
    // 押すと popup が閉じて返事が来ないので、待たずに押す
    await popup.evaluate(`setTimeout(() => document.querySelector('#draw').click())`)
    await this.page.locator('draw-and-save .bar').waitFor()
    await expect.poll(() => this.popupTarget()).toBe('')
  }

  /** 画面の座標で、点を順に通る線を引く。 */
  async stroke(points: readonly [number, number][]): Promise<void> {
    const { mouse } = this.page
    for (const [index, [x, y]] of points.entries()) {
      await mouse.move(x, y, { steps: index === 0 ? 1 : 5 })
      if (index === 0) await mouse.down()
    }
    await mouse.up()
  }

  /** popup はタブを切り替えると閉じるので、開き直したときに出る内容を確かめる。 */
  async expectStatus(error: ErrorKey): Promise<void> {
    await this.page.bringToFront()
    await this.expectFailure(await this.openPopup(), error)
  }

  downloadNames = () => [...this.#completed]
}

export const test = base.extend<{ scale: number; extension: Extension }>({
  scale: [1, { option: true }],
  extension: async ({ scale }, use, testInfo) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      // deviceScaleFactor のエミュレーションは captureVisibleTab に効かない
      viewport: null,
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
        '--enable-unsafe-extension-debugging',
        '--window-size=1000,800',
        `--force-device-scale-factor=${scale}`,
      ],
    })
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
    const page = context.pages()[0] ?? (await context.newPage())
    const browser = await context.browser()?.newBrowserCDPSession()
    if (!browser) throw new Error('browser is not available')
    const downloads = testInfo.outputPath('downloads')
    await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, eventsEnabled: true })
    await use(new Extension(page, worker, browser, downloads))
    await context.close()
  },
})

export { expect }
