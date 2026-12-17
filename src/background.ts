import type {
  BackgroundMessage,
  ErrorKey,
  Format,
  Message,
  MosaicRequest,
  OffscreenMessage,
  PopupMessage,
  Status,
  Step,
} from './messages.ts'
import { averageCells } from './mosaic.ts'
import { DIM_OPACITY } from './shapes.ts'

/** captureVisibleTab は 1 秒に 2 回まで。 */
const SHOT_INTERVAL_MS = 510
const MAX_RETRIES = 5

class CaptureError extends Error {
  readonly key: ErrorKey
  constructor(key: ErrorKey) {
    super(key)
    this.key = key
  }
}

type Tab = { id: number; windowId: number; title: string }

let status: Status = { phase: 'idle' }
let stopRequested = false

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function setStatus(next: Status): void {
  status = next
  const message: PopupMessage = { to: 'popup', status }
  // popup は閉じていてもよい
  chrome.runtime.sendMessage(message).catch(() => {})
}

const sendToOffscreen = async (message: OffscreenMessage): Promise<number> => {
  const result = await chrome.runtime.sendMessage<OffscreenMessage, { files: number } | { error: string }>(message)
  if ('error' in result) throw new Error(result.error)
  return result.files
}

/** ページの中で実行する。途中でページが移動していれば失敗する。 */
async function runInPage<Args extends unknown[], Result>(
  tabId: number,
  func: (...args: Args) => Result,
  ...args: Args
): Promise<NonNullable<Awaited<Result>>> {
  const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func, args })
  // ページ側で例外が起きると、Chrome は result を空にして返す
  if (injection?.result === undefined || injection.result === null) throw new CaptureError('errorUnknown')
  return injection.result
}

const createShooter = ({ id, windowId }: Tab) => {
  let nextShotAt = 0
  const assertActive = async () => {
    // ほかのタブを写してしまわないように、撮る前と後の両方で確かめる
    if (!(await chrome.tabs.get(id)).active) throw new CaptureError('errorTabChanged')
  }
  return async (): Promise<string> => {
    for (let attempt = 1; ; attempt++) {
      await sleep(Math.max(nextShotAt - Date.now(), 0))
      await assertActive()
      try {
        const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' })
        await assertActive()
        return dataUrl
      } catch (error) {
        if (attempt === MAX_RETRIES || !String(error).includes('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND')) throw error
      } finally {
        nextShotAt = Date.now() + SHOT_INTERVAL_MS
      }
    }
  }
}

async function capturePage(tab: Tab, format: Format): Promise<number> {
  const target = { tabId: tab.id }
  try {
    await chrome.scripting.executeScript({ target, files: ['page.js'] })
  } catch {
    throw new CaptureError('errorRestricted')
  }
  const shoot = createShooter(tab)
  try {
    const geometry = await runInPage(tab.id, () => globalThis.pageCapture?.begin())
    if (geometry === 'pinchZoom') throw new CaptureError('errorPinchZoom')

    let step: Step = await runInPage(tab.id, () => globalThis.pageCapture?.step())
    for (let retries = 0; ; ) {
      const dataUrl = await shoot()
      const result = await runInPage(tab.id, () => globalThis.pageCapture?.confirm())
      if (result === 'resized') throw new CaptureError('errorResized')
      if (result === 'moved') {
        if (++retries > MAX_RETRIES) throw new CaptureError('errorUnknown')
        step = await runInPage(tab.id, () => globalThis.pageCapture?.retry())
        continue
      }
      retries = 0
      const { offset, overlayTop } = step
      await sendToOffscreen({ to: 'offscreen', type: 'shot', dataUrl, offset, overlayTop })
      setStatus({ phase: 'capturing', progress: step.progress })
      if (step.atEnd || stopRequested) break
      step = await runInPage(tab.id, () => globalThis.pageCapture?.advance())
    }
    setStatus({ phase: 'saving' })
    return await sendToOffscreen({ to: 'offscreen', type: 'save', format, name: tab.title, geometry })
  } finally {
    // ページが移動や終了していれば、戻すものもない
    await chrome.scripting.executeScript({ target, func: () => globalThis.pageCapture?.restore() }).catch(() => {})
  }
}

async function start(tab: Tab, format: Format): Promise<void> {
  if (status.phase === 'capturing' || status.phase === 'saving') return
  stopRequested = false
  setStatus({ phase: 'capturing', progress: 0 })
  try {
    if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument()
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: [chrome.offscreen.Reason.BLOBS],
      justification: 'Stitch screenshots and save them as a file',
    })
    setStatus({ phase: 'done', files: await capturePage(tab, format) })
  } catch (error) {
    console.error(error)
    setStatus({ phase: 'failed', error: error instanceof CaptureError ? error.key : 'errorUnknown' })
  }
}

/** ツールバーからの保存。進み具合と中止は popup が受け持つが、開けなくても保存は進める。 */
async function saveFromPage({ id, windowId, title = '' }: chrome.tabs.Tab, format: Format): Promise<Status | null> {
  if (id === undefined) return null
  const saving = start({ id, windowId, title }, format)
  chrome.action.openPopup().catch(console.error)
  await saving
  const popups = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.POPUP] })
  return popups.length > 0 ? null : status
}

function handle(message: BackgroundMessage): Status {
  if (message.type === 'start') void start(message.tab, message.format)
  if (message.type === 'stop') stopRequested = true
  return status
}

const toPath = (path: string) => new Path2D(path)

/** いま見えている画面から、マスごとの平均の色を求める。ページには色だけを返し、元の画像は渡さない。 */
async function readMosaic(tab: chrome.tabs.Tab | undefined, request: MosaicRequest): Promise<number[] | null> {
  if (tab?.id === undefined || status.phase === 'capturing') return null
  const dataUrl = await createShooter({ id: tab.id, windowId: tab.windowId, title: '' })()
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob())
  const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')
  if (!context) return null
  context.drawImage(bitmap, 0, 0)
  const scale = bitmap.width / request.innerWidth
  const { cell, columns, rows, inks, dims } = request
  const toPixels = (matrix: DOMMatrix2DInit) => new DOMMatrix([scale, 0, 0, scale, 0, 0]).multiply(DOMMatrix.fromMatrix(matrix))
  // 黒を重ねて暗くした色は、覆い焼きでちょうど元に戻る
  const level = DIM_OPACITY * 255
  context.fillStyle = `rgb(${level} ${level} ${level})`
  context.globalCompositeOperation = 'color-dodge'
  for (const { path, matrix, clip } of dims) {
    context.save()
    context.setTransform(scale, 0, 0, scale, 0, 0)
    context.beginPath()
    context.rect(clip.x, clip.y, clip.width, clip.height)
    context.clip()
    context.setTransform(toPixels(matrix))
    context.fill(toPath(path), 'evenodd')
    context.restore()
  }
  // 上に重ねたものは、透明にして色の平均から外す
  context.globalCompositeOperation = 'destination-out'
  context.fillStyle = context.strokeStyle = '#000'
  context.lineCap = context.lineJoin = 'round'
  for (const { path, matrix, width, isFilled } of inks) {
    context.setTransform(toPixels(matrix))
    context.lineWidth = width
    if (isFilled) context.fill(toPath(path))
    context.stroke(toPath(path))
  }
  const area = { x: 0, y: 0, width: columns * cell * scale, height: rows * cell * scale }
  return averageCells(context.getImageData(0, 0, bitmap.width, bitmap.height), area, columns, rows)
}

chrome.runtime.onMessage.addListener(
  (message: Message, sender, sendResponse: (result: Status | number[] | null) => void) => {
    if (message.to !== 'background') return
    const { tab } = sender
    const answer =
      message.type === 'mosaic'
        ? readMosaic(tab, message.request)
        : message.type === 'save' && tab
          ? saveFromPage(tab, message.format)
          : null
    if (!answer) {
      sendResponse(handle(message))
      return
    }
    answer.then(sendResponse, (error) => {
      console.error(error)
      sendResponse(null)
    })
    // あとから返事をする
    return true
  },
)

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'toggle-drawing' || tab?.id === undefined) return
  // 撮影の途中で出し入れすると、ツールバーが写ったり、線が途中から消えたりする
  if (status.phase === 'capturing') return
  const target = { tabId: tab.id }
  // Chrome が許さないページでは何も起きない
  chrome.scripting
    .executeScript({ target, files: ['draw.js'] })
    .then(() => chrome.scripting.executeScript({ target, func: () => globalThis.drawing?.toggle() }))
    .catch(console.error)
})
