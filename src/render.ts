import {
  boundsOf,
  counterRadius,
  HIGHLIGHTER_OPACITY,
  HIGHLIGHTER_SCALE,
  mosaicCell,
  type Shape,
  shapePath,
  textSize,
} from './shapes.ts'

export type MarkElement = HTMLElement | SVGSVGElement

const SVG = 'http://www.w3.org/2000/svg'

export function createSvg<Tag extends keyof SVGElementTagNameMap>(
  tag: Tag,
  attributes: Record<string, string>,
): SVGElementTagNameMap[Tag] {
  const element = document.createElementNS(SVG, tag)
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
  return element
}

const px = (value: number) => `${value}px`

function renderPaths({ tool, points, color, width }: Shape): SVGPathElement[] {
  const isFilled = tool === 'arrow'
  const strokeWidth = width * (tool === 'highlighter' ? HIGHLIGHTER_SCALE : 1)
  const d = shapePath(tool, points, width)
  const ink = createSvg('path', {
    d,
    fill: isFilled ? color : 'none',
    stroke: color,
    'stroke-width': String(isFilled ? 1 : strokeWidth),
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    opacity: String(tool === 'highlighter' ? HIGHLIGHTER_OPACITY : 1),
  })
  // 細い線でも押せるように、見えない太い線を重ねる。囲むだけの四角は、内側ではページに触れられるように縁だけ
  const hit = createSvg('path', {
    class: tool === 'spotlight' ? 'hit inside' : 'hit',
    d: isFilled ? shapePath('pen', points, width) : d,
    fill: 'none',
    'stroke-width': String(Math.max(strokeWidth, 16)),
  })
  // スポットライトの見た目は、外側を暗くする幕のほうで描く
  return tool === 'spotlight' ? [hit] : [ink, hit]
}

const createDiv = () => document.createElement('div')

/** 形に合わせて要素を描き直す。 */
export function updateMark(element: MarkElement, shape: Shape): void {
  const { tool, points, color, width } = shape
  if (element instanceof SVGSVGElement) {
    element.replaceChildren(...renderPaths(shape))
    return
  }
  const { style } = element
  if (element instanceof HTMLCanvasElement) {
    const bounds = boundsOf(points)
    Object.assign(style, { left: px(bounds.x), top: px(bounds.y), width: px(bounds.width), height: px(bounds.height) })
    return
  }
  const { x, y } = points[0] ?? { x: 0, y: 0 }
  if (tool === 'counter') {
    const radius = counterRadius(width)
    element.textContent = String(shape.number)
    Object.assign(style, {
      left: px(x - radius),
      top: px(y - radius),
      width: px(radius * 2),
      height: px(radius * 2),
      background: color,
      color: color === '#FFFFFF' ? '#1d1d20' : '#fff',
      fontSize: px(radius * 1.2),
      lineHeight: px(radius * 2),
    })
    return
  }
  element.textContent = shape.text ?? ''
  Object.assign(style, { left: px(x), top: px(y), color, fontSize: px(textSize(width)) })
}

export function createMark(shape: Shape): MarkElement {
  const { tool } = shape
  const element =
    tool === 'mosaic'
      ? document.createElement('canvas')
      : tool === 'text' || tool === 'counter'
        ? createDiv()
        : createSvg('svg', {})
  element.setAttribute('class', `mark ${tool}`)
  updateMark(element, shape)
  return element
}

/** ぼかしのマスの数。 */
export function mosaicGrid({ points, width }: Shape): { columns: number; rows: number } {
  const bounds = boundsOf(points)
  const cell = mosaicCell(width)
  return { columns: Math.max(Math.round(bounds.width / cell), 1), rows: Math.max(Math.round(bounds.height / cell), 1) }
}

/** ぼかしを、マスごとの色で塗る。 */
export function paintMosaic(canvas: HTMLCanvasElement, columns: number, rows: number, colors: readonly number[]): void {
  canvas.width = columns
  canvas.height = rows
  const context = canvas.getContext('2d')
  if (!context) return
  const pixels = Uint8ClampedArray.from({ length: columns * rows * 4 }, (_, index) =>
    index % 4 === 3 ? 255 : (colors[Math.floor(index / 4) * 3 + (index % 4)] ?? 128),
  )
  context.putImageData(new ImageData(pixels, columns, rows), 0, 0)
}
