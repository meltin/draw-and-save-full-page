import {
  type Draw,
  type Frame,
  imageScale,
  maxPdfPageHeight,
  type Plan,
  planLayout,
  type Rect,
  splitTiles,
  type Tile,
} from './layout.ts'
import type { Format, Geometry, Message } from './messages.ts'
import { buildPdf, encodePdfImage } from './pdf.ts'

/** 保存が終わったあと、ダウンロードが読み終えるまで Blob を残しておく時間。 */
const KEEP_BLOBS_MS = 60_000

const shots: { image: Blob; offset: number; overlayTop: number | null }[] = []

const roundRect = ({ x, y, width, height }: Rect, scale: number): Rect => {
  const left = Math.round(x * scale)
  const top = Math.round(y * scale)
  return { x: left, y: top, width: Math.round((x + width) * scale) - left, height: Math.round((y + height) * scale) - top }
}

function createContext(width: number, height: number): OffscreenCanvasRenderingContext2D {
  const context = new OffscreenCanvas(width, height).getContext('2d', { alpha: false, willReadFrequently: true })
  if (!context) throw new Error('canvas is not available')
  // 大きすぎる canvas はエラーにならず白紙になるので、いちばん端に書けるかを確かめる
  context.fillStyle = '#123456'
  context.fillRect(width - 1, height - 1, 1, 1)
  if (context.getImageData(width - 1, height - 1, 1, 1).data[0] !== 0x12) throw new Error('canvas is too large')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  return context
}

/** その行でいちばん多い色。サイドバーなどの下に余る部分を、自然に続けるために使う。 */
function dominantColor(image: ImageBitmap, { x, width }: Rect, row: number): string {
  const context = createContext(width, 1)
  context.drawImage(image, x, row, width, 1, 0, 0, width, 1)
  const { data } = context.getImageData(0, 0, width, 1)
  const counts = new Map<string, number>()
  for (let pixel = 0; pixel < data.length; pixel += 4) {
    const color = `rgb(${data[pixel]} ${data[pixel + 1]} ${data[pixel + 2]})`
    counts.set(color, (counts.get(color) ?? 0) + 1)
  }
  return [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best), ['#ffffff', 0])[0]
}

const overlaps = (tile: Tile, y: number, height: number) => y < tile.top + tile.height && y + height > tile.top

async function renderTile({ width, draws, fillers }: Plan, tile: Tile): Promise<OffscreenCanvasRenderingContext2D> {
  const context = createContext(width, tile.height)
  const drawFrame = async ({ frame, source, y }: Draw) => {
    const shot = shots[frame]
    if (!shot) return
    const image = await createImageBitmap(shot.image)
    const { x, y: top, width: w, height: h } = source
    context.drawImage(image, x, top, w, h, x, y - tile.top, w, h)
    image.close()
  }
  for (const draw of draws) if (overlaps(tile, draw.y, draw.source.height)) await drawFrame(draw)

  const first = shots[0]
  const visible = fillers.filter(({ y, height }) => overlaps(tile, y, height))
  if (first && visible.length > 0) {
    const image = await createImageBitmap(first.image)
    for (const filler of visible) {
      context.fillStyle = dominantColor(image, filler, filler.y - 1)
      context.fillRect(filler.x, filler.y - tile.top, filler.width, filler.height)
    }
    image.close()
  }
  return context
}

function download(blob: Blob, name: string): void {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  link.click()
}

const pad = (value: number) => String(value).padStart(2, '0')

function fileName(title: string): string {
  const now = new Date()
  const date = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-')
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join('.')
  return `${title.slice(0, 80).trim() || 'page'} ${date} ${time}`
}

async function save(format: Format, title: string, geometry: Geometry): Promise<number> {
  const first = shots[0]
  if (!first) throw new Error('nothing was captured')
  const { width, height } = await createImageBitmap(first.image)
  const scale = imageScale(width, geometry.innerWidth, geometry.devicePixelRatio)
  const clip = geometry.clip ? roundRect(geometry.clip, scale) : { x: 0, y: 0, width, height }
  const frames = shots.map(
    ({ offset, overlayTop }): Frame => ({
      offset: Math.round(offset * scale),
      overlayTop: overlayTop === null ? null : Math.round(overlayTop * scale),
    }),
  )
  const plan = planLayout({ width, height }, clip, frames)
  const name = fileName(title)

  if (format === 'pdf') {
    const pages = []
    for (const tile of splitTiles(plan, maxPdfPageHeight(scale))) {
      pages.push(await encodePdfImage(await renderTile(plan, tile)))
    }
    download(buildPdf(pages, scale), `${name}.pdf`)
    return 1
  }
  const tiles = splitTiles(plan)
  for (const [index, tile] of tiles.entries()) {
    const { canvas } = await renderTile(plan, tile)
    const suffix = tiles.length > 1 ? `-${index + 1}` : ''
    download(await canvas.convertToBlob({ type: 'image/png' }), `${name}${suffix}.png`)
  }
  return tiles.length
}

async function handle(message: Message): Promise<{ files: number } | { error: string }> {
  try {
    if (message.to !== 'offscreen') return { files: 0 }
    if (message.type === 'shot') {
      const { dataUrl, offset, overlayTop } = message
      shots.push({ image: await (await fetch(dataUrl)).blob(), offset, overlayTop })
      return { files: 0 }
    }
    const files = await save(message.format, message.name, message.geometry)
    setTimeout(() => window.close(), KEEP_BLOBS_MS)
    return { files }
  } catch (error) {
    return { error: String(error) }
  }
}

chrome.runtime.onMessage.addListener((message: Message, _sender, sendResponse) => {
  if (message.to !== 'offscreen') return false
  void handle(message).then(sendResponse)
  return true
})
