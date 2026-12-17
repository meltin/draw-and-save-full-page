import {
  BOX_RADIUS,
  boundsOf,
  centerOf,
  counterRadius,
  HIGHLIGHTER_OPACITY,
  HIGHLIGHTER_SCALE,
  rectanglePath,
  type Shape,
  shapePath,
  textSize,
  turnedBounds,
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

function renderPaths({ tool, points, color, width, rotation = 0 }: Shape): SVGPathElement[] {
  const center = centerOf(boundsOf(points))
  const transform = `rotate(${(rotation * 180) / Math.PI} ${center.x} ${center.y})`
  const isFilled = tool === 'arrow'
  const strokeWidth = width * (tool === 'highlighter' ? HIGHLIGHTER_SCALE : 1)
  const d = shapePath(tool, points, width)
  const ink = createSvg('path', {
    d,
    transform,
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
    transform,
    fill: 'none',
    'stroke-width': String(Math.max(strokeWidth, 16)),
  })
  // スポットライトの見た目は、外側を暗くする幕のほうで描く
  return tool === 'spotlight' ? [hit] : [ink, hit]
}

const createDiv = () => document.createElement('div')

/** 形に合わせて要素を描き直す。 */
export function updateMark(element: MarkElement, shape: Shape): void {
  const { tool, points, color, width, rotation = 0 } = shape
  if (element instanceof SVGSVGElement) {
    element.replaceChildren(...renderPaths(shape))
    return
  }
  const { style } = element
  if (tool === 'mosaic') {
    // マスは画面に対してまっすぐなままなので、回した後を囲む四角に塗り、はみ出した所を切り落とす
    const bounds = boundsOf(points)
    const { x, y, width: outerWidth, height: outerHeight } = turnedBounds(bounds, rotation)
    const outline = rectanglePath(
      { x: bounds.left - x, y: bounds.top - y },
      { x: bounds.right - x, y: bounds.bottom - y },
      rotation,
    )
    Object.assign(style, {
      left: px(x),
      top: px(y),
      width: px(outerWidth),
      height: px(outerHeight),
      // clip-path だけで丸めると、引いている途中の枠まで切れてしまう
      borderRadius: rotation === 0 ? (shape.radius ?? px(BOX_RADIUS)) : '',
      clipPath: rotation === 0 ? '' : `path("${outline}")`,
    })
    return
  }
  const { x, y } = points[0] ?? { x: 0, y: 0 }
  style.rotate = rotation === 0 ? '' : `${rotation}rad`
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
  const element = tool === 'text' || tool === 'counter' || tool === 'mosaic' ? createDiv() : createSvg('svg', {})
  element.setAttribute('class', `mark ${tool}`)
  if (tool === 'mosaic') element.append(createCanvas(0, 0))
  updateMark(element, shape)
  return element
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

/** 画面を左上からマスに分けた、マスごとの平均の色。 */
export type Grid = { cell: number; columns: number; rows: number; colors: readonly number[] }

/** ぼかしを、画面の bounds の位置にあるマスの色で塗る。大きさを変えても、マスは画面に対して動かない。 */
export function paintMosaic(element: MarkElement, { cell, columns, rows, colors }: Grid, bounds: DOMRect): void {
  const left = Math.floor(bounds.left / cell)
  const top = Math.floor(bounds.top / cell)
  const width = Math.max(Math.ceil(bounds.right / cell) - left, 1)
  const height = Math.max(Math.ceil(bounds.bottom / cell) - top, 1)
  const canvas = createCanvas(width, height)
  const pixels = Uint8ClampedArray.from({ length: width * height * 4 }, (_, index) => {
    const column = left + (Math.floor(index / 4) % width)
    const row = top + Math.floor(index / 4 / width)
    if (index % 4 === 3) return 255
    const isKnown = column >= 0 && column < columns && row >= 0 && row < rows
    return isKnown ? (colors[(row * columns + column) * 3 + (index % 4)] ?? 128) : 128
  })
  canvas.getContext('2d')?.putImageData(new ImageData(pixels, width, height), 0, 0)
  Object.assign(canvas.style, {
    left: px(left * cell - bounds.left),
    top: px(top * cell - bounds.top),
    width: px(width * cell),
    height: px(height * cell),
  })
  element.replaceChildren(canvas)
}

/** 新しい色が届くまで、前の見た目を引き継ぐ。 */
export function copyMosaic(from: MarkElement, to: MarkElement): void {
  const source = from.querySelector('canvas')
  if (!source || source.width === 0) return
  const canvas = createCanvas(source.width, source.height)
  canvas.style.cssText = source.style.cssText
  canvas.getContext('2d')?.drawImage(source, 0, 0)
  to.replaceChildren(canvas)
}

export const isPainted = (element: MarkElement) => element.querySelector('canvas')?.width !== 0
