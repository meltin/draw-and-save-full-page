export type Point = { x: number; y: number }
export type DrawTool = 'pen' | 'highlighter' | 'arrow' | 'rectangle' | 'text' | 'counter' | 'mosaic' | 'spotlight'

/** 描いたもの 1 つ。色や位置を変えるときは、書き換えずに新しく作る（取り消しで戻せるように）。 */
export type Shape = {
  tool: DrawTool
  /** 線は通った点すべて、囲むものは始点と終点、テキストは左上、番号は中心。 */
  points: readonly Point[]
  color: string
  width: number
  text?: string
  number?: number
  /** 囲む四角の真ん中で回した角度（ラジアン、時計回り）。points は回す前の位置。 */
  rotation?: number
  /** ぼかしの角の丸み（border-radius の値）。なければ、どの角も BOX_RADIUS。 */
  radius?: string
}

/** LookHere と同じ 5 段階。 */
export const WIDTHS = [2, 4, 6, 10, 16] as const
/** スポットライトの外の暗さ。 */
export const DIM_OPACITY = 0.55
export const HIGHLIGHTER_SCALE = 4.5
export const HIGHLIGHTER_OPACITY = 0.4
export const textSize = (width: number) => 10 + width * 3
export const counterRadius = (width: number) => Math.max(9, width * 2.2)
/** ぼかしのマス目の大きさ。本文の文字なら、いちばん細かくても 1 マスに 1 文字ほど入る。 */
export const mosaicCell = (width: number) => 8 + width * 2
/** 四角で囲んで決めるもの。 */
export const isBox = (tool: DrawTool) => tool === 'rectangle' || tool === 'mosaic' || tool === 'spotlight'

/** 四角、ぼかし、スポットライトの角の丸み。LookHere と同じ。 */
export const BOX_RADIUS = 8
const format = (value: number) => String(Math.round(value * 100) / 100)
const at = ({ x, y }: Point) => `${format(x)} ${format(y)}`

/** Shift を押している間の終点。四角は縦横をそろえ、線と矢印は 15 度刻みのまっすぐな線にする。 */
export function constrain(tool: DrawTool, start: Point, point: Point): Point {
  const dx = point.x - start.x
  const dy = point.y - start.y
  if (isBox(tool)) {
    const side = Math.max(Math.abs(dx), Math.abs(dy))
    return { x: start.x + (dx < 0 ? -side : side), y: start.y + (dy < 0 ? -side : side) }
  }
  const step = Math.PI / 12
  const angle = Math.round(Math.atan2(dy, dx) / step) * step
  const length = Math.hypot(dx, dy)
  return { x: start.x + length * Math.cos(angle), y: start.y + length * Math.sin(angle) }
}

/**
 * 矢印の輪郭。先の三角へ向かって軸が太くなる。三角と軸は長く引くほど大きくなり、短い矢印では縮む。
 * 比率は LookHere の arrowOutline と同じ。
 */
export function arrowOutline(start: Point, end: Point, width: number): Point[] {
  const length = Math.hypot(end.x - start.x, end.y - start.y)
  if (length === 0) return []
  const along = { x: (end.x - start.x) / length, y: (end.y - start.y) / length }
  const headLength = Math.min(Math.max(width * 3.5, Math.min(length * 0.13, width * 7)), length / 1.5)
  const headHalf = headLength * 0.42
  const shaftHalf = Math.min(Math.max(width * 0.5, headHalf * 0.34), headHalf * 0.45)
  const side = [
    { distance: 0, offset: shaftHalf * 0.3 },
    { distance: length - headLength, offset: shaftHalf },
    { distance: length - headLength, offset: headHalf },
    { distance: length, offset: 0 },
  ]
  const place = (distance: number, offset: number): Point => ({
    x: start.x + along.x * distance - along.y * offset,
    y: start.y + along.y * distance + along.x * offset,
  })
  return [
    ...side.map(({ distance, offset }) => place(distance, offset)),
    ...side.toReversed().map(({ distance, offset }) => place(distance, -offset)),
  ]
}

/** 通った点の中点を 2 次曲線でつなぎ、手描きの線をなめらかにする。 */
function smoothPath(points: readonly Point[]): string {
  const [first, ...rest] = points
  const last = points.at(-1)
  if (!first || !last) return ''
  const curves = rest.slice(0, -1).map((point, index) => {
    const next = rest[index + 1] ?? point
    return `Q${at(point)} ${at({ x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 })}`
  })
  // 1 点だけでも、丸い端の点として描かれる
  return `M${at(first)}${curves.join('')}L${at(last)}`
}

/** rotation は、四角の真ん中で回す角度。 */
export function rectanglePath(a: Point, b: Point, rotation = 0): string {
  const bounds = boundsOf([a, b])
  const { left, top, right, bottom, width, height } = bounds
  const r = Math.min(BOX_RADIUS, width / 2, height / 2)
  const on = (x: number, y: number) => at(turn({ x, y }, centerOf(bounds), rotation))
  const arc = `A${format(r)} ${format(r)} 0 0 1 `
  return (
    `M${on(left + r, top)}L${on(right - r, top)}${arc}${on(right, top + r)}L${on(right, bottom - r)}${arc}${on(right - r, bottom)}` +
    `L${on(left + r, bottom)}${arc}${on(left, bottom - r)}L${on(left, top + r)}${arc}${on(left + r, top)}z`
  )
}

/** SVG の path の d。 */
export function shapePath(tool: DrawTool, points: readonly Point[], width: number): string {
  const first = points[0]
  const last = points.at(-1)
  if (!first || !last) return ''
  if (tool === 'arrow') {
    const outline = arrowOutline(first, last, width)
    return outline.length > 0 ? `M${outline.map(at).join('L')}z` : ''
  }
  return isBox(tool) ? rectanglePath(first, last) : smoothPath(points)
}

export function boundsOf(points: readonly Point[]): DOMRect {
  const xs = points.map(({ x }) => x)
  const ys = points.map(({ y }) => y)
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  return new DOMRect(left, top, Math.max(...xs) - left, Math.max(...ys) - top)
}

export const centerOf = ({ x, y, width, height }: DOMRect): Point => ({ x: x + width / 2, y: y + height / 2 })

/** point を center のまわりに回す。 */
export function turn({ x, y }: Point, center: Point, rotation: number): Point {
  const [dx, dy] = [x - center.x, y - center.y]
  const [sin, cos] = [Math.sin(rotation), Math.cos(rotation)]
  return { x: center.x + dx * cos - dy * sin, y: center.y + dx * sin + dy * cos }
}

export const cornersOf = ({ left, top, right, bottom }: DOMRect): Point[] => [
  { x: left, y: top },
  { x: right, y: top },
  { x: right, y: bottom },
  { x: left, y: bottom },
]

/** bounds を真ん中で回したものを、すっぽり囲むまっすぐな四角。 */
export function turnedBounds(bounds: DOMRect, rotation = 0): DOMRect {
  if (rotation === 0) return bounds
  return boundsOf(cornersOf(bounds).map((corner) => turn(corner, centerOf(bounds), rotation)))
}

/**
 * 角のつまみを from から to へ動かしたときの点。反対の角 anchor は動かない。
 * keepRatio なら、つまみを anchor との対角線の上だけで動かす。
 * 回してあるものは、anchor と from は回す前の位置、to は from に画面の上で動かした分を足した位置で渡す。
 */
export function stretch(
  points: readonly Point[],
  anchor: Point,
  from: Point,
  to: Point,
  keepRatio: boolean,
  rotation = 0,
): Point[] {
  const size = { x: from.x - anchor.x, y: from.y - anchor.y }
  const local = turn(to, from, -rotation)
  const next = { x: local.x - anchor.x, y: local.y - anchor.y }
  const uniform = (next.x * size.x + next.y * size.y) / (size.x ** 2 + size.y ** 2 || 1)
  // まっすぐな線のように幅や高さがなければ、その向きには伸ばさない
  const scaleX = size.x === 0 ? 1 : keepRatio ? uniform : next.x / size.x
  const scaleY = size.y === 0 ? 1 : keepRatio ? uniform : next.y / size.y
  const stretched = points.map(({ x, y }) => ({
    x: anchor.x + (x - anchor.x) * scaleX,
    y: anchor.y + (y - anchor.y) * scaleY,
  }))
  if (rotation === 0) return stretched
  // 大きさが変わると回す中心も動くので、反対の角が画面の上でずれた分を戻す
  const before = turn(anchor, centerOf(boundsOf(points)), rotation)
  const after = turn(anchor, centerOf(boundsOf(stretched)), rotation)
  return stretched.map(({ x, y }) => ({ x: x + before.x - after.x, y: y + before.y - after.y }))
}
