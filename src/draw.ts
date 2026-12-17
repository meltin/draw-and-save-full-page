import styles from './draw.css'
import { allElements, HOST_TAG, isRootScroller, override, pickScroller, scrollerClip, scrollRange } from './dom.ts'
import { commit, createHistory, type History, redo, undo } from './history.ts'
import { type BackgroundMessage, describe, type Dim, type Format, type Ink, type Status } from './messages.ts'
import { copyMosaic, createMark, createSvg, type Grid, isPainted, type MarkElement, paintMosaic, updateMark } from './render.ts'
import {
  BOX_RADIUS,
  boundsOf,
  centerOf,
  constrain,
  DIM_OPACITY,
  type DrawTool,
  isBox,
  mosaicCell,
  type Point,
  rectanglePath,
  type Shape,
  stretch,
  textSize,
  turnedBounds,
} from './shapes.ts'
import { type Command, type Style, type Tool, Toolbar, toolForKey } from './toolbar.ts'

const STYLE_KEY = 'style'
const DEFAULT_STYLE: Style = { color: '#FF3B30', highlighter: '#FFCC00', width: 4 }
/** 貼りついた要素からこれだけはみ出していても、その要素に描いたものとみなす。 */
const PINNED_MARGIN = 12
/** 読み取った画面の色を、次のぼかしにも使い回す時間。画面を撮れるのは 1 秒に 2 回まで。 */
const SCREEN_LIFETIME_MS = 1000
/** 縁のにじみも含めて色を拾わないように、描いたものを太らせる分。 */
const INK_MARGIN = 4
const TOOLBAR_SHADOW = 32
/** ページの端より十分に遠い所。 */
const FAR = 1e6

type Layer = 'page' | 'scroller'
/**
 * 描いた場所の下にあった要素と、そのときの位置。あとで動いたら、描いたものも一緒に動かす。
 * isPinned は、固定ヘッダーのように、撮影でその要素が隠れたら一緒に隠すもの。
 */
type Anchor = { element: Element; origin: Point; isPinned: boolean }
/** coverOf は、貼りついたものにまたがるぼかしの、そちら側の覆い。本体の要素を指し、本体と一緒に直したり消したりする。 */
type Mark = { shape: Shape; element: MarkElement; layer: Layer; anchor: Anchor | null; coverOf?: MarkElement }

/** 画面から読み取った、描いたものの下にある色。 */
type Screen = Grid & { origins: Record<Layer, Point>; readAt: number }

const LAYERS = ['page', 'scroller'] as const
/** 選択の枠の四隅。0 が左か上、1 が右か下。 */
const CORNERS = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }] as const

/** 向きごとのカーソル。22.5 度から 67.5 度の間なら、右下がりの矢印になる。 */
const RESIZE_CURSORS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'] as const
/** Shift を押しながら回すときの刻み。 */
const ROTATION_STEP = Math.PI / 12

const createDiv = (className: string) => {
  const element = document.createElement('div')
  element.className = className
  return element
}

const nextFrames = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
const offsetPoints = (points: readonly Point[], { x, y }: Point) => points.map((point) => ({ x: point.x + x, y: point.y + y }))
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const overlaps = (a: DOMRect, b: DOMRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top
/** 下にあるものを覆うもの。スクロールする中身にかかっていたら、枠ではなく中身のほうに付ける。 */
const covers = (tool: DrawTool) => tool === 'mosaic' || tool === 'spotlight'

const isEditable = (target: EventTarget | undefined) =>
  target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select'))

const pageElementsAt = (x: number, y: number) =>
  document.elementsFromPoint(x, y).filter((element) => element.localName !== HOST_TAG)

/** その場所にある要素を、shadow DOM の中から外へ順に返す。 */
function* pathAt(x: number, y: number, root: Document | ShadowRoot = document): Generator<Element> {
  const top = root.elementsFromPoint(x, y).find((element) => element.localName !== HOST_TAG && root.contains(element))
  const shadow = top instanceof HTMLElement && chrome.dom.openOrClosedShadowRoot(top)
  if (shadow) yield* pathAt(x, y, shadow)
  for (let element = top ?? null; element; element = element.parentElement) yield element
}

/** 要素の四角。回した要素の getBoundingClientRect は、囲むまっすぐな四角になるので、真ん中だけを使う。 */
function boxOf(element: HTMLElement, width: number, rotation = 0): Ink {
  const rect = element.getBoundingClientRect()
  const center = centerOf(rect)
  const [w, h] = rotation === 0 ? [rect.width, rect.height] : [element.offsetWidth, element.offsetHeight]
  const { a, b, c, d, e, f } = new DOMMatrix().translate(center.x, center.y).rotate((rotation * 180) / Math.PI)
  return { path: `M${-w / 2} ${-h / 2}h${w}v${h}h${-w}z`, matrix: { a, b, c, d, e, f }, width, isFilled: true }
}

class Drawing {
  readonly #host = document.createElement(HOST_TAG)
  readonly #root = this.#host.attachShadow({ mode: 'open' })
  readonly #layers = { page: createDiv('layer'), scroller: createDiv('layer') }
  /** スポットライトの外を暗くする幕。ぼかしより上、線や文字より下に置く。 */
  readonly #dims = { page: createSvg('svg', { class: 'dim' }), scroller: createSvg('svg', { class: 'dim' }) }
  readonly #viewport = createDiv('viewport')
  readonly #surface = createDiv('surface')
  readonly #selection = createDiv('selection')
  readonly #knobs = CORNERS.map(() => createDiv('knob'))
  readonly #toolbar = new Toolbar({
    pick: (tool) => this.#pick(tool),
    run: (command) => this.#run(command),
    restyle: (style) => this.#restyle(style),
    save: (format) => void this.#save(format),
  })
  readonly #resize = new ResizeObserver(() => this.#align())
  #scroller = pickScroller()
  #scrollRange = -1
  #history = createHistory<readonly Mark[]>([])
  #tool: Tool = 'pen'
  #style = DEFAULT_STYLE
  #optionsOpen = true
  /** 描いている途中のもの。 */
  #draft: Mark | null = null
  #selected: Mark | null = null
  /** 文字の入力欄。before は、書き直しているもの。 */
  #editor: { element: HTMLTextAreaElement; layer: Layer; shape: Shape; before?: Mark } | null = null
  #listeners: AbortController | null = null
  #showScrollbar: (() => void) | null = null
  #isCapturing = false
  #screen: Screen | null = null
  /** 隠しているはずのものが見えてしまわないように、画面の読み取りはひとつずつ順に行う。 */
  #reads = Promise.resolve()
  #isReading = false

  constructor() {
    // 拡張を入れ直すと、前の分が動かないまま残っている
    for (const stale of document.querySelectorAll(HOST_TAG)) stale.remove()
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(styles)
    this.#root.adoptedStyleSheets = [sheet]
    for (const layer of LAYERS) this.#dims[layer].append(createSvg('path', { 'fill-rule': 'evenodd', 'fill-opacity': String(DIM_OPACITY) }))
    this.#selection.append(
      // つまみのすぐ外側を掴むと回る
      ...CORNERS.map(({ x, y }) => {
        const handle = createDiv('turner')
        Object.assign(handle.style, { left: `${x * 100}%`, top: `${y * 100}%`, scale: `${x ? -1 : 1} ${y ? -1 : 1}` })
        handle.addEventListener('pointerdown', (event) => this.#turnSelected(event))
        return handle
      }),
      ...CORNERS.map(({ x, y }, index) => {
        const knob = this.#knobs[index] ?? createDiv('knob')
        Object.assign(knob.style, { left: `${x * 100}%`, top: `${y * 100}%` })
        knob.addEventListener('pointerdown', (event) => this.#stretchSelected(event, { x, y }))
        return knob
      }),
    )
    this.#viewport.append(this.#layers.scroller)
    this.#root.append(this.#layers.page, this.#viewport, this.#surface, this.#toolbar.element)
    this.#surface.addEventListener('pointerdown', (event) => this.#begin(event))
    this.#surface.addEventListener('pointermove', () => this.#readAhead())
    this.#surface.addEventListener('wheel', (event) => this.#scrollThrough(event), { passive: false })
    this.#surface.addEventListener('mousedown', (event) => event.preventDefault())
    for (const layer of [this.#layers.page, this.#layers.scroller]) {
      layer.addEventListener('pointerdown', (event) => this.#grab(event))
      // 掴んでいる間に、ページの文字を選択しないようにする
      layer.addEventListener('mousedown', (event) => {
        if (event.target !== this.#editor?.element) event.preventDefault()
      })
      // 押すたびに要素を並べ直すので、dblclick は届かない
      layer.addEventListener('mouseup', (event) => {
        if (event.detail === 2 && this.#selected?.shape.tool === 'text') this.#rewrite(this.#selected)
      })
    }
    void this.#loadStyle()
  }

  /** 描いたものが付いている領域。撮影でも同じ領域を動かす。 */
  get scroller(): Element | undefined {
    return this.#listeners && this.#scroller.isConnected ? this.#scroller : undefined
  }

  open(): void {
    if (this.#listeners) return
    document.documentElement.append(this.#host)
    this.#host.hidden = false
    if (this.#history.present.length === 0 || !this.#scroller.isConnected) this.#scroller = pickScroller()
    // 撮影ではスクロールバーを消す。描くときから消しておかないと、幅が変わって折り返しがずれる
    if (this.#scroller instanceof HTMLElement) {
      this.#showScrollbar = override(this.#scroller, { 'scrollbar-width': 'none' })
    }
    this.#listeners = new AbortController()
    const { signal } = this.#listeners
    window.addEventListener('keydown', (event) => this.#onKey(event), { capture: true, signal })
    window.addEventListener('resize', () => this.#onResize(), { signal })
    window.addEventListener('scroll', () => this.#align(), { capture: true, passive: true, signal })
    window.addEventListener('scrollend', () => this.#readAhead(), { capture: true, signal })
    // 描いたものの外を押したら、選択をやめる
    window.addEventListener(
      'pointerdown',
      (event) => {
        if (event.target === this.#host) return
        this.#finishText()
        this.#select(null)
      },
      { capture: true, signal },
    )
    this.#resize.observe(document.documentElement)
    this.#resize.observe(this.#scroller)
    if (document.body) this.#resize.observe(document.body)
    this.#optionsOpen = true
    this.#applyTool()
    this.#onResize()
  }

  /** 描いたものは捨てずに隠す。もう一度開くと戻る。 */
  close(): void {
    this.#finishText()
    this.#cancelDraft()
    this.#select(null)
    this.#listeners?.abort()
    this.#listeners = null
    this.#resize.disconnect()
    this.#showScrollbar?.()
    this.#showScrollbar = null
    this.#host.hidden = true
  }

  toggle(): void {
    if (this.#listeners) this.close()
    else this.open()
  }

  beginCapture(): void {
    this.#finishText()
    this.#cancelDraft()
    this.#select(null)
    this.#isCapturing = true
    // 色を読み取っている途中のぼかしは、灰色のままでも必ず隠した状態で撮る
    this.#showMarks()
    this.#updateInteraction()
  }

  /** clip は、2 枚目以降で内側のスクロール領域だけを写すときの範囲。 */
  beforeShot(clip: DOMRect | null): void {
    this.#align()
    // 枠の側に描いたものが領域にかかっていると、撮るたびに繰り返し写るので、領域の外だけを見せる
    const origin = this.#origin('page')
    this.#layers.page.style.clipPath = clip
      ? `path(evenodd, "M-${FAR} -${FAR}H${FAR}V${FAR}H-${FAR}z` +
        `M${clip.left - origin.x} ${clip.top - origin.y}h${clip.width}v${clip.height}h-${clip.width}z")`
      : ''
  }

  endCapture(): void {
    this.#layers.page.style.clipPath = ''
    this.#isCapturing = false
    this.#showMarks()
    this.#updateInteraction()
    // 撮影のために読み取りを飛ばしたもの
    for (const mark of this.#history.present) if (!isPainted(mark.element)) this.#fillMosaic(mark)
  }

  /** 道具と、描いたものの当たり判定。撮影中はどれも切り、ページの要素だけが見えるようにする。 */
  #updateInteraction(): void {
    const isSelecting = this.#tool === 'select'
    this.#surface.hidden = this.#isCapturing || isSelecting
    this.#toolbar.element.hidden = this.#isCapturing
    for (const layer of LAYERS) {
      this.#layers[layer].classList.toggle('selectable', !this.#isCapturing && isSelecting)
    }
  }

  async #loadStyle(): Promise<void> {
    const { [STYLE_KEY]: saved } = await chrome.storage.local.get<{ [STYLE_KEY]?: Partial<Style> }>(STYLE_KEY)
    this.#style = { ...DEFAULT_STYLE, ...saved }
    this.#render()
  }

  #render(): void {
    const { past, present, future } = this.#history
    const selected = this.#selected?.shape
    const target = this.#tool === 'select' ? selected?.tool : this.#optionsOpen ? this.#tool : undefined
    this.#toolbar.update({
      tool: this.#tool,
      // スポットライトには、変えられるものがない
      target: target === 'spotlight' ? undefined : target,
      style: selected
        ? { color: selected.color, highlighter: selected.color, width: selected.width }
        : this.#style,
      canUndo: past.length > 0,
      canRedo: future.length > 0,
      isEmpty: present.length === 0,
    })
  }

  #setHistory(history: History<readonly Mark[]>, selected: Mark | null = null): void {
    this.#history = history
    this.#selected = selected
    this.#arrange()
    this.#render()
  }

  /** 見えているもの。描いている途中のものも含む。 */
  #visible(): readonly Mark[] {
    return this.#draft ? [...this.#history.present, this.#draft] : this.#history.present
  }

  /** 下から、ぼかし、暗い幕、そのほか、選択の枠の順に重ねる。 */
  #arrange(): void {
    for (const layer of LAYERS) {
      const marks = this.#visible().filter((mark) => mark.layer === layer)
      const isMosaic = ({ shape }: Mark) => shape.tool === 'mosaic'
      this.#layers[layer].replaceChildren(
        ...marks.filter(isMosaic).map(({ element }) => element),
        this.#dims[layer],
        ...marks.filter((mark) => !isMosaic(mark)).map(({ element }) => element),
        ...(this.#selected?.layer === layer ? [this.#selection] : []),
      )
    }
    this.#align()
  }

  #add(shape: Shape, layer: Layer, bounds?: DOMRect): void {
    const mark = this.#place(shape, layer, bounds)
    const added = [mark, ...this.#coversOf(mark)]
    this.#setHistory(commit(this.#history, [...this.#history.present, ...added]))
    for (const each of added) this.#fillMosaic(each)
  }

  /** 選んでいるものを差し替える。元のものは、取り消しで戻せるように履歴に残る。 */
  #replace(before: Mark, after: Mark, parts: readonly Mark[]): void {
    const marks = this.#without(before, [after, ...parts])
    this.#setHistory(commit(this.#history, marks), after)
    if (after.shape.tool === 'mosaic') copyMosaic(before.element, after.element)
    for (const each of [after, ...parts]) this.#fillMosaic(each)
  }

  /** 覆いごと取り除き、代わりがあれば同じ重なりの順に入れる。 */
  #without(mark: Mark, substitutes: readonly Mark[] = []): readonly Mark[] {
    return this.#history.present
      .filter(({ coverOf }) => coverOf !== mark.element)
      .flatMap((each) => (each === mark ? substitutes : [each]))
  }

  /** 下にあるものに合わせて、付ける層と相手を決める。 */
  #place(shape: Shape, drawnLayer: Layer, measured = boundsOf(shape.points), host?: Element): Mark {
    const from = this.#origin(drawnLayer)
    const straight = new DOMRect(from.x + measured.x, from.y + measured.y, measured.width, measured.height)
    const bounds = turnedBounds(straight, shape.rotation)
    const below = pageElementsAt(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
    const pinned = host ?? this.#pinnedAround(below[0], bounds, shape.tool === 'mosaic' ? 0 : PINNED_MARGIN)
    // 貼りついたものにかかっているだけなら、その下のページに付ける
    const element = pinned ?? below.find((each) => !this.#pinnedParent(each))
    const isInside = covers(shape.tool) && !pinned && this.#isInner && overlaps(bounds, scrollerClip(this.#scroller))
    const layer = pinned && !this.#scroller.contains(pinned) ? 'page' : isInside ? 'scroller' : drawnLayer
    const to = this.#origin(layer)
    const placed = { ...shape, points: offsetPoints(shape.points, { x: from.x - to.x, y: from.y - to.y }) }
    return { shape: placed, element: createMark(placed), layer, anchor: this.#findAnchor(element, pinned !== null, layer) }
  }

  /**
   * 画面で隠した所は、保存した画像でも隠れていなければならない。貼りついたものは撮ると別の位置に写るので、
   * ぼかしがかかっている分を、そちらにも付ける。
   */
  #coversOf({ shape, element, layer, anchor }: Mark): Mark[] {
    if (shape.tool !== 'mosaic') return []
    const { x, y } = this.#origin(layer)
    // 回したものは、囲むまっすぐな四角で多めに覆う
    const { left, top, right, bottom } = turnedBounds(boundsOf(offsetPoints(shape.points, { x, y })), shape.rotation)
    const onTop = pageElementsAt((left + right) / 2, (top + bottom) / 2)[0]
    return [...allElements()].flatMap((host) => {
      if (host.contains(this.#scroller) || anchor?.element === host || !this.#isPinned(host)) return []
      if (!host.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return []
      const rect = host.getBoundingClientRect()
      // 画面いっぱいのものは、ダイアログの幕のように手前にあるときだけ。奥の飾りなら、隠すものはない
      if (rect.width >= innerWidth && rect.height >= innerHeight && !host.contains(onTop ?? null)) return []
      const start = { x: Math.max(left, rect.left) - x, y: Math.max(top, rect.top) - y }
      const end = { x: Math.min(right, rect.right) - x, y: Math.min(bottom, rect.bottom) - y }
      if (start.x >= end.x || start.y >= end.y) return []
      const points = [start, end]
      // 継ぎ目の角まで丸めると、保存したときにそこから中身が見える。本体の角にあたる所だけを丸める
      const [isLeft, isTop, isRight, isBottom] = [rect.left <= left, rect.top <= top, rect.right >= right, rect.bottom >= bottom]
      const radius = [isLeft && isTop, isRight && isTop, isRight && isBottom, isLeft && isBottom]
        .map((isOuter) => (isOuter && !shape.rotation ? `${BOX_RADIUS}px` : '0'))
        .join(' ')
      const cover = this.#place({ ...shape, points, rotation: 0, radius }, layer, boundsOf(points), host)
      return [{ ...cover, coverOf: element }]
    })
  }

  get #isInner(): boolean {
    return !isRootScroller(this.#scroller)
  }

  /** スクロールしても動かない要素か。内側の領域がスクロールするページでは、その上に重ねたものも動かない。 */
  #isPinned(element: Element): boolean {
    const { position } = getComputedStyle(element)
    return (
      position === 'fixed' ||
      position === 'sticky' ||
      (position === 'absolute' && this.#isInner && !this.#scroller.contains(element))
    )
  }

  /** その要素を画面に貼りつけている、いちばん近い親。 */
  #pinnedParent(from: Element | undefined): Element | null {
    for (let element = from ?? null; element; element = element.parentElement) {
      if (element.contains(this.#scroller)) return null
      if (this.#isPinned(element)) return element
    }
    return null
  }

  /** 画面に貼りついた要素の中に収まって描かれたなら、その要素。 */
  #pinnedAround(below: Element | undefined, bounds: DOMRect, margin: number): Element | null {
    const element = this.#pinnedParent(below)
    if (!element) return null
    const { left, top, right, bottom } = element.getBoundingClientRect()
    const isWithin =
      bounds.left >= left - margin &&
      bounds.right <= right + margin &&
      bounds.top >= top - margin &&
      bounds.bottom <= bottom + margin
    return isWithin ? element : null
  }

  #findAnchor(element: Element | undefined, isPinned: boolean, layer: Layer): Anchor | null {
    if (!element || element.contains(document.body)) return null
    // 内側の領域の中身は、枠の側に描いたものの手がかりにならない。逆も同じ
    if (this.#isInner && this.#scroller.contains(element) !== (layer === 'scroller')) return null
    const { left, top } = element.getBoundingClientRect()
    const origin = this.#origin(layer)
    return { element, origin: { x: left - origin.x, y: top - origin.y }, isPinned }
  }

  #pick(tool: Tool): void {
    this.#finishText()
    this.#selected = null
    // 選択中のツールをもう一度押すと、色と太さの帯を出し入れする
    this.#optionsOpen = tool !== this.#tool || !this.#optionsOpen
    this.#tool = tool
    this.#arrange()
    this.#applyTool()
  }

  #applyTool(): void {
    const tool = this.#tool
    this.#updateInteraction()
    this.#surface.classList.toggle('text-tool', tool === 'text')
    // ページの入力欄に残ったままだと、1 文字キーがそこに入ってしまう
    if (tool !== 'select') this.#blurPage()
    this.#render()
    this.#readAhead()
  }

  /** ページの入力欄や埋め込みの枠から、キー入力を取り戻す。 */
  #blurPage(): void {
    let element = document.activeElement
    while (element instanceof HTMLElement && element !== this.#host) {
      const inner = chrome.dom.openOrClosedShadowRoot(element)?.activeElement
      if (!inner) return element.blur()
      element = inner
    }
  }

  #run(command: Command): void {
    this.#finishText()
    switch (command) {
      case 'undo':
        return this.#setHistory(undo(this.#history))
      case 'redo':
        return this.#setHistory(redo(this.#history))
      case 'clear':
        return this.#setHistory(commit(this.#history, []))
      case 'close':
        return this.close()
    }
  }

  async #save(format: Format): Promise<void> {
    const message: BackgroundMessage = { to: 'background', type: 'save', format }
    const status = await chrome.runtime.sendMessage<BackgroundMessage, Status | null>(message).catch(() => null)
    if (status) this.#toolbar.showNote(describe(status))
  }

  #restyle(style: Partial<Style>): void {
    const { color, highlighter, width } = style
    if (this.#selected) {
      // 選んだものだけを変える。次に描くものの色や太さには引き継がない
      const before = this.#selected
      const restyled = (mark: Mark): Mark => {
        const shape = {
          ...mark.shape,
          color: highlighter ?? color ?? mark.shape.color,
          width: width ?? mark.shape.width,
        }
        return { ...mark, shape, element: createMark(shape) }
      }
      const after = restyled(before)
      const parts = this.#history.present
        .filter(({ coverOf }) => coverOf === before.element)
        .map((cover) => ({ ...restyled(cover), coverOf: after.element }))
      return this.#replace(before, after, parts)
    }
    this.#style = { ...this.#style, ...style }
    void chrome.storage.local.set({ [STYLE_KEY]: this.#style })
    this.#render()
  }

  #onResize(): void {
    this.#toolbar.fit()
    this.#align()
  }

  #onKey(event: KeyboardEvent): void {
    // 日本語の変換中の Esc や文字は、変換のもの
    if (event.isComposing || this.#isCapturing) return
    // 拡張を入れ直すと、前のスクリプトもページに残る。キーを横取りしないように手を引く
    if (!this.#host.isConnected) {
      this.#listeners?.abort()
      this.#listeners = null
      return
    }
    const target = event.composedPath()[0]
    const handled = target === this.#editor?.element ? this.#onEditorKey(event) : this.#onToolKey(event, target)
    if (!handled) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  #onEditorKey(event: KeyboardEvent): boolean {
    if (event.key !== 'Escape') return false
    this.#finishText()
    return true
  }

  #onToolKey(event: KeyboardEvent, target: EventTarget | undefined): boolean {
    if (isEditable(target) || event.altKey) return false
    // かな入力のままでも効くように、英字でなければ押した場所で見る
    const letter = /^[a-z]$/i.test(event.key) ? event.key : event.code.slice(3)
    if (event.metaKey || event.ctrlKey) {
      if (letter.toLowerCase() !== 'z') return false
      this.#run(event.shiftKey ? 'redo' : 'undo')
      return true
    }
    if (event.key === 'Escape') {
      if (this.#draft) this.#cancelDraft()
      else this.close()
      return true
    }
    const selected = this.#selected
    if (selected && (event.key === 'Delete' || event.key === 'Backspace')) {
      this.#setHistory(commit(this.#history, this.#without(selected)))
      return true
    }
    const tool = event.shiftKey ? undefined : toolForKey(letter)
    if (!tool) return false
    if (tool !== this.#tool) this.#pick(tool)
    return true
  }

  #layerAt({ clientX, clientY }: MouseEvent): Layer {
    if (!this.#isInner) return 'page'
    const { left, right, top, bottom } = scrollerClip(this.#scroller)
    return clientX >= left && clientX < right && clientY >= top && clientY < bottom ? 'scroller' : 'page'
  }

  /** 層の中での座標の原点が、いま画面のどこにあるか。 */
  #origin(layer: Layer): Point {
    const { left, top } = layer === 'page' ? this.#host.getBoundingClientRect() : scrollerClip(this.#scroller)
    return { x: left, y: layer === 'page' ? top : top - this.#scroller.scrollTop }
  }

  #toLayer({ clientX, clientY }: MouseEvent, layer: Layer): Point {
    const { x, y } = this.#origin(layer)
    return { x: clientX - x, y: clientY - y }
  }

  #begin(event: PointerEvent): void {
    if (event.button !== 0 || this.#draft) return
    // 入力中にほかの場所を押したら、確定だけする
    if (this.#editor) return this.#finishText()
    this.#optionsOpen = false
    this.#render()
    const tool = this.#tool
    if (tool === 'select') return
    if (tool === 'text') return this.#startText(event)
    const layer = this.#layerAt(event)
    const { color, highlighter, width } = this.#style
    const shape: Shape = {
      tool,
      points: [this.#toLayer(event, layer)],
      color: tool === 'highlighter' ? highlighter : color,
      width,
      // いまある番号の続きから振る。全消去すると 1 に戻る
      ...(tool === 'counter' && {
        number: Math.max(0, ...this.#history.present.map((mark) => mark.shape.number ?? 0)) + 1,
      }),
    }
    const element = createMark(shape)
    element.classList.add('draft', 'pending')
    this.#draft = { shape, element, layer, anchor: null }
    this.#arrange()
    if (tool === 'mosaic') this.#prepareScreen(width, () => this.#draft && this.#paintMosaic(this.#draft))
    this.#follow(
      this.#surface,
      event,
      (next) => this.#extend(next),
      () => this.#finishDraft(),
      () => this.#cancelDraft(),
    )
  }

  /** 押してから離すまでを追う。 */
  #follow(
    element: Element,
    { pointerId }: PointerEvent,
    onMove: (event: PointerEvent) => void,
    onEnd: () => void,
    onCancel: () => void,
  ): void {
    this.#blurPage()
    const controller = new AbortController()
    const listen = (type: 'pointermove' | 'pointerup' | 'pointercancel', listener: (event: PointerEvent) => void) =>
      element.addEventListener(
        type,
        (event) => {
          if (event instanceof PointerEvent) listener(event)
        },
        { signal: controller.signal },
      )
    element.setPointerCapture(pointerId)
    listen('pointermove', onMove)
    listen('pointerup', (event) => {
      controller.abort()
      onMove(event)
      onEnd()
    })
    listen('pointercancel', () => {
      controller.abort()
      onCancel()
    })
  }

  #extend(event: PointerEvent): void {
    const draft = this.#draft
    const start = draft?.shape.points[0]
    if (!draft || !start) return
    const { layer, shape } = draft
    const { tool } = shape
    const latest = this.#toLayer(event, layer)
    const nextPoints = (): readonly Point[] => {
      if (tool === 'counter') return [latest]
      if (event.shiftKey) return [start, constrain(tool, start, latest)]
      if (tool === 'arrow' || isBox(tool)) return [start, latest]
      // http のページには getCoalescedEvents がない
      const passed = (event.getCoalescedEvents?.() ?? []).map((each) => this.#toLayer(each, layer))
      return [...shape.points, ...(passed.length > 0 ? passed : [latest])]
    }
    this.#draft = { ...draft, shape: { ...shape, points: nextPoints() } }
    updateMark(draft.element, this.#draft.shape)
    if (tool === 'mosaic') this.#paintMosaic(this.#draft)
    this.#updateDims()
  }

  #finishDraft(): void {
    const draft = this.#draft
    if (!draft) return
    this.#cancelDraft()
    const { tool, points } = draft.shape
    const { width, height } = boundsOf(points)
    // 押しただけの矢印や四角は、見えないものが残るだけなので捨てる
    if ((tool === 'arrow' || isBox(tool)) && Math.max(width, height) < 3) return
    this.#add(draft.shape, draft.layer)
  }

  #cancelDraft(): void {
    if (!this.#draft) return
    this.#draft = null
    this.#arrange()
  }

  #startText(event: PointerEvent): void {
    const layer = this.#layerAt(event)
    const { x, y } = this.#toLayer(event, layer)
    const { color, width } = this.#style
    // 押した所が、1 行目の高さの真ん中になるようにする
    this.#openEditor({ tool: 'text', points: [{ x, y: y - textSize(width) * 0.65 }], color, width }, layer)
  }

  /** 確定した文字を、色も大きさもそのままで書き直す。 */
  #rewrite(before: Mark): void {
    const points = offsetPoints(before.shape.points, this.#drift(before))
    this.#select(null)
    before.element.toggleAttribute('hidden', true)
    this.#openEditor({ ...before.shape, points }, before.layer, before)
  }

  #openEditor(shape: Shape, layer: Layer, before?: Mark): void {
    const element = document.createElement('textarea')
    updateMark(element, shape)
    element.className = 'text'
    element.value = shape.text ?? ''
    element.rows = 1
    element.spellcheck = false
    element.ariaLabel = chrome.i18n.getMessage('tool_text')
    this.#editor = { element, layer, shape, before }
    this.#layers[layer].append(element)
    element.focus({ preventScroll: true })
  }

  #finishText(): void {
    if (!this.#editor) return
    const { element: editor, layer, shape: started, before } = this.#editor
    this.#editor = null
    const { offsetLeft, offsetTop, offsetWidth, offsetHeight, value: text } = editor
    const bounds = new DOMRect(offsetLeft, offsetTop, offsetWidth, offsetHeight)
    editor.remove()
    const shape = { ...started, text }
    const isEmpty = text.trim() === ''
    if (!before) {
      if (!isEmpty) this.#add(shape, layer, bounds)
      return
    }
    before.element.toggleAttribute('hidden', false)
    if (isEmpty) this.#setHistory(commit(this.#history, this.#without(before)))
    else if (text !== before.shape.text) this.#replace(before, this.#place(shape, layer, bounds), [])
  }

  #select(mark: Mark | null): void {
    if (mark === this.#selected) return
    this.#selected = mark
    this.#arrange()
    this.#render()
  }

  /** いまの見た目の範囲（層の座標）。つまみで伸び縮みさせるものは、点を囲む四角。 */
  #boundsOf({ shape, element }: Mark): DOMRect {
    if (element instanceof SVGSVGElement || shape.tool === 'mosaic') return boundsOf(shape.points)
    return new DOMRect(element.offsetLeft, element.offsetTop, element.offsetWidth, element.offsetHeight)
  }

  /** 描いたものを掴んで動かす。 */
  #grab(event: PointerEvent): void {
    const target = event.target
    if (event.button !== 0 || !(target instanceof Node) || this.#selection.contains(target)) return
    if (target === this.#editor?.element) return
    this.#finishText()
    const { present } = this.#history
    const grabbed = present.findLast(({ element }) => element.contains(target))
    const mark = present.find(({ element }) => element === grabbed?.coverOf) ?? grabbed
    if (!mark || this.#tool !== 'select') return
    this.#select(mark)
    const start = this.#toLayer(event, mark.layer)
    this.#edit(event, mark, (shape, next) => {
      const { x, y } = this.#toLayer(next, mark.layer)
      return { ...shape, points: offsetPoints(shape.points, { x: x - start.x, y: y - start.y }) }
    })
  }

  /** 選んだものを、四隅のつまみで伸び縮みさせる。 */
  #stretchSelected(event: PointerEvent, corner: Point): void {
    const mark = this.#selected
    if (event.button !== 0 || !mark) return
    const start = this.#toLayer(event, mark.layer)
    this.#edit(event, mark, (shape, next) => {
      const { left, top, width, height } = boundsOf(shape.points)
      const from = { x: left + width * corner.x, y: top + height * corner.y }
      const anchor = { x: left + width * (1 - corner.x), y: top + height * (1 - corner.y) }
      const { x, y } = this.#toLayer(next, mark.layer)
      const to = { x: from.x + x - start.x, y: from.y + y - start.y }
      return { ...shape, points: stretch(shape.points, anchor, from, to, next.shiftKey, shape.rotation) }
    })
  }

  /** 選んだものを、真ん中のまわりに回す。Shift を押している間は 15 度刻みになる。 */
  #turnSelected(event: PointerEvent): void {
    const mark = this.#selected
    if (event.button !== 0 || !mark) return
    const [center] = offsetPoints([centerOf(this.#boundsOf(mark))], this.#drift(mark))
    if (!center) return
    const angleOf = (at: PointerEvent) => {
      const { x, y } = this.#toLayer(at, mark.layer)
      return Math.atan2(y - center.y, x - center.x)
    }
    const start = angleOf(event)
    this.#edit(event, mark, (shape, next) => {
      const rotation = (shape.rotation ?? 0) + angleOf(next) - start
      return { ...shape, rotation: next.shiftKey ? Math.round(rotation / ROTATION_STEP) * ROTATION_STEP : rotation }
    })
  }

  /** 掴んでいる間は見た目だけを変え、離したときに新しいものと差し替える。 */
  #edit(event: PointerEvent, mark: Mark, change: (shape: Shape, event: PointerEvent) => Shape): void {
    const grabbed = { ...mark.shape, points: offsetPoints(mark.shape.points, this.#drift(mark)) }
    const start = { x: event.clientX, y: event.clientY }
    const preview: { mark: Mark; isMoved: boolean } = { mark: { ...mark, anchor: null, shape: grabbed }, isMoved: false }
    const isMosaic = mark.shape.tool === 'mosaic'
    const painted = [...mark.element.childNodes]
    if (isMosaic) this.#prepareScreen(mark.shape.width, () => preview.isMoved && this.#paintMosaic(preview.mark))
    const finish = () => {
      const moved = preview.isMoved ? this.#place(preview.mark.shape, mark.layer, this.#boundsOf(preview.mark)) : null
      // 元のものは履歴に残るので、見た目を戻しておく
      updateMark(mark.element, mark.shape)
      if (isMosaic) mark.element.replaceChildren(...painted)
      if (moved) this.#replace(mark, moved, this.#coversOf(moved))
      else this.#arrange()
    }
    this.#follow(
      this.#selection,
      event,
      (next) => {
        // 押しただけで少しぶれても、動かしたことにしない
        preview.isMoved ||= distance(start, { x: next.clientX, y: next.clientY }) >= 3
        if (!preview.isMoved) return
        preview.mark = { ...preview.mark, shape: change(grabbed, next) }
        mark.element.style.translate = ''
        updateMark(mark.element, preview.mark.shape)
        if (isMosaic) this.#paintMosaic(preview.mark)
        this.#showSelection(preview.mark)
        this.#updateDims(mark, preview.mark)
      },
      finish,
      () => {
        preview.isMoved = false
        finish()
      },
    )
  }

  #showSelection(mark: Mark): void {
    const { x, y, width, height } = this.#boundsOf(mark)
    const drift = this.#drift(mark)
    Object.assign(this.#selection.style, {
      left: `${x + drift.x}px`,
      top: `${y + drift.y}px`,
      width: `${width}px`,
      height: `${height}px`,
      rotate: `${mark.shape.rotation ?? 0}rad`,
    })
    const turned = Math.round((mark.shape.rotation ?? 0) / (Math.PI / 4))
    for (const [index, { style }] of this.#knobs.entries()) {
      // 左上と右下は右下がり、ほかの 2 つは右上がり
      const direction = index === 0 || index === 3 ? 1 : 3
      style.cursor = RESIZE_CURSORS[(((turned + direction) % 4) + 4) % 4] ?? ''
    }
    // 文字と番号の大きさは帯で変える。点 1 つだけの線は、伸ばしようがない
    const canStretch = mark.shape.points.length > 1 && Math.max(width, height) > 0
    this.#selection.classList.toggle('fixed-size', !canStretch)
    this.#selection.classList.toggle('dot', Math.max(width, height) === 0)
  }

  /** 下にあるものが描いたときから動いた分。 */
  #drift({ anchor, layer }: Mark): Point {
    const rect = anchor?.element.getBoundingClientRect()
    // 消えたり隠れたりした要素は、位置の手がかりにならない
    if (!anchor || !rect || (rect.width === 0 && rect.height === 0)) return { x: 0, y: 0 }
    const origin = this.#origin(layer)
    const drift = { x: rect.left - origin.x - anchor.origin.x, y: rect.top - origin.y - anchor.origin.y }
    return Math.hypot(drift.x, drift.y) < 0.5 ? { x: 0, y: 0 } : drift
  }

  /** 画像が遅れて入るなどでページの中身が動いたら、描いたものも付いていかせる。 */
  #align(): void {
    this.#track()
    for (const mark of this.#history.present) {
      const { element, anchor } = mark
      const { x, y } = this.#drift(mark)
      element.style.translate = x === 0 && y === 0 ? '' : `${x}px ${y}px`
      if (this.#isCapturing && anchor?.isPinned) {
        element.style.visibility = anchor.element.checkVisibility({ opacityProperty: true }) ? '' : 'hidden'
      }
    }
    if (this.#selected) this.#showSelection(this.#selected)
    this.#updateDims()
  }

  /** スポットライトの外を暗くする。before があれば、その代わりに after の位置を使う。 */
  #updateDims(before?: Mark, after?: Mark): void {
    const spots = this.#visible()
      .filter(({ shape }) => shape.tool === 'spotlight')
      .map((mark) => (mark === before && after ? after : mark))
    const holes = (layer: Layer) =>
      spots
        .filter((spot) => spot.layer === layer)
        .map((spot) => {
          const [start, end] = offsetPoints(spot.shape.points, this.#drift(spot))
          return start && end ? rectanglePath(start, end, spot.shape.rotation) : ''
        })
        .join('')
    // 内側のスクロール領域は中の層が暗くするので、枠の層からは抜いておく。重ねると二重に暗くなる
    const clip = this.#isInner ? scrollerClip(this.#scroller) : new DOMRect()
    const { x, y } = this.#origin('page')
    const inner = `M${clip.x - x} ${clip.y - y}h${clip.width}v${clip.height}h${-clip.width}z`
    const everywhere = `M${-FAR} ${-FAR}H${FAR}V${FAR}H${-FAR}z`
    for (const layer of LAYERS) {
      const path = layer === 'page' ? everywhere + inner + holes(layer) : everywhere + holes(layer)
      this.#dims[layer].firstElementChild?.setAttribute('d', spots.length > 0 ? path : '')
    }
  }

  get #origins(): Record<Layer, Point> {
    return { page: this.#origin('page'), scroller: this.#origin('scroller') }
  }

  /** 読み取ってから、スクロールもマスの変更もしていないか。 */
  #isCurrent(cell: number): boolean {
    const screen = this.#screen
    const origins = this.#origins
    return screen?.cell === cell && LAYERS.every((layer) => distance(screen.origins[layer], origins[layer]) < 0.5)
  }

  /** 引いたり動かしたりしている間に見せる色を用意する。手元に色があればすぐに使い、古ければ読み直す。 */
  #prepareScreen(width: number, onReady: () => void): void {
    const cell = mosaicCell(width)
    if (this.#isCurrent(cell)) onReady()
    this.#reads = this.#reads.then(() => this.#readScreen(cell)).then(onReady)
  }

  /** ぼかしを引き始めたときにすぐ色が出るように、先に画面を読んでおく。 */
  #readAhead(): void {
    if (this.#tool !== 'mosaic' || this.#draft || this.#isReading) return
    const cell = mosaicCell(this.#style.width)
    if (this.#isCurrent(cell)) return
    this.#reads = this.#reads.then(() => this.#readScreen(cell))
  }

  /** ぼかしに、その下にあるものの色を入れる。 */
  #fillMosaic(mark: Mark): void {
    const { element, shape } = mark
    const cell = mosaicCell(shape.width)
    if (shape.tool !== 'mosaic' || (this.#paintMosaic(mark) && this.#isCurrent(cell))) return
    // 色が届くまでは枠だけを見せる。灰色で塗ると、それが読み取りに写る
    if (!isPainted(element)) element.classList.add('pending')
    this.#reads = this.#reads.then(async () => {
      if (!this.#paintMosaic(mark)) {
        // 塗ってあるものは、下の色を知るために、読み取る間だけ隠す
        await this.#readScreen(cell, isPainted(element) ? [element] : [])
        this.#paintMosaic(mark)
      }
      // 読み取れなくても、灰色で隠しておく
      element.classList.remove('pending')
    })
  }

  /** 読み取ってある色で塗る。下の色がすべて分かっていれば true。 */
  #paintMosaic(mark: Mark): boolean {
    const screen = this.#screen
    const { layer, shape, element } = mark
    const cell = mosaicCell(shape.width)
    if (screen?.cell !== cell) return false
    const { x, y } = screen.origins[layer]
    const drift = this.#drift(mark)
    const straight = boundsOf(offsetPoints(shape.points, { x: x + drift.x, y: y + drift.y }))
    const bounds = turnedBounds(straight, shape.rotation)
    const { left, top, right, bottom } = bounds
    const isInside = left >= 0 && top >= 0 && right <= screen.columns * cell && bottom <= screen.rows * cell
    if (!isInside && !this.#isCurrent(cell)) return false
    paintMosaic(element, screen, bounds)
    element.classList.remove('pending')
    return true
  }

  /** ぼかしより上に重なっている、描いたものやツールバーの色が付いている所。塗ってあるぼかしは、下の色そのものなので含めない。 */
  #inks(): Ink[] {
    const marks = this.#visible().flatMap(({ element, shape }): Ink[] => {
      // 引いている途中や色を待っているぼかしは、枠だけ
      if (element.matches('.mosaic:is(.draft, .pending)') && element instanceof HTMLElement) {
        return [{ ...boxOf(element, 8), isFilled: false }]
      }
      if (covers(shape.tool)) return []
      if (element instanceof HTMLElement) return [boxOf(element, INK_MARGIN, shape.rotation)]
      const path = element.querySelector('path')
      const matrix = path?.getScreenCTM()
      if (!path || !matrix) return []
      const { a, b, c, d, e, f } = matrix
      const width = Number(path.getAttribute('stroke-width')) + INK_MARGIN
      return [{ path: path.getAttribute('d') ?? '', matrix: { a, b, c, d, e, f }, width, isFilled: shape.tool === 'arrow' }]
    })
    // 選択の枠は、縁とつまみだけ
    const frames = this.#selected ? [{ ...boxOf(this.#selection, 24, this.#selected.shape.rotation), isFilled: false }] : []
    return [...marks, ...frames, ...this.#toolbar.panels.map((panel) => boxOf(panel, TOOLBAR_SHADOW * 2))]
  }

  #dimmed(): Dim[] {
    return LAYERS.flatMap((layer) => {
      const path = this.#dims[layer].querySelector('path')
      const matrix = path?.getScreenCTM()
      const d = path?.getAttribute('d')
      if (!matrix || !d) return []
      const { x, y, width, height } =
        layer === 'page' ? new DOMRect(0, 0, innerWidth, innerHeight) : this.#viewport.getBoundingClientRect()
      const { a, b, c, d: scaleY, e, f } = matrix
      return [{ path: d, matrix: { a, b, c, d: scaleY, e, f }, clip: { x, y, width, height } }]
    })
  }

  /** 画面の色を読み取る。hidden は、読み取る間だけ隠すもの。 */
  async #readScreen(cell: number, hidden: readonly MarkElement[] = []): Promise<void> {
    const age = performance.now() - (this.#screen?.readAt ?? 0)
    const isFresh = this.#isCurrent(cell) && age < SCREEN_LIFETIME_MS
    // 撮影中に消すと、下にあるものが写ってしまう
    if (isFresh || this.#isCapturing) return
    this.#isReading = true
    for (const { style } of hidden) style.visibility = 'hidden'
    await nextFrames()
    // 撮影が始まっていれば、もう見せてある
    if (!this.#isCapturing) {
      const origins = this.#origins
      const grid = { cell, columns: Math.ceil(innerWidth / cell), rows: Math.ceil(innerHeight / cell) }
      const request = { ...grid, innerWidth, inks: this.#inks(), dims: this.#dimmed() }
      const message: BackgroundMessage = { to: 'background', type: 'mosaic', request }
      const colors = await chrome.runtime.sendMessage<BackgroundMessage, number[] | null>(message).catch(() => null)
      if (colors) this.#screen = { ...grid, colors, origins, readAt: performance.now() }
    }
    if (!this.#isCapturing) for (const { style } of hidden) style.visibility = ''
    this.#isReading = false
  }

  #showMarks(): void {
    const marks = [...this.#history.present.map(({ element }) => element), this.#selection, ...Object.values(this.#dims)]
    for (const { style, classList } of marks) {
      style.visibility = ''
      classList.remove('pending')
    }
  }

  /** 内側のスクロール領域に描いたものを、その領域の動きに合わせる。 */
  #track(): void {
    if (isRootScroller(this.#scroller)) return
    const { left, top, width, height } = scrollerClip(this.#scroller)
    Object.assign(this.#viewport.style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${width}px`,
      height: `${height}px`,
    })
    const range = scrollRange(this.#scroller)
    if (range === this.#scrollRange) return
    this.#scrollRange = range
    const layer = this.#layers.scroller
    for (const animation of layer.getAnimations()) animation.cancel()
    // scroll イベントで動かすと 1 フレーム遅れて揺れるので、スクロールそのものに連動させる
    layer.animate(
      { transform: ['translateY(0)', `translateY(${-range}px)`] },
      { timeline: new ScrollTimeline({ source: this.#scroller }), fill: 'both' },
    )
  }

  /** 描く面の上でのホイールを、下にある内側のスクロール領域へ渡す。ページ自体のスクロールはそのまま通る。 */
  #scrollThrough(event: WheelEvent): void {
    if (event.ctrlKey || event.deltaY === 0) return
    const top = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1)
    for (const element of pathAt(event.clientX, event.clientY)) {
      if (isRootScroller(element)) return
      if (!['auto', 'scroll'].includes(getComputedStyle(element).overflowY)) continue
      // body の overflow はページ全体のものになることがあり、見た目の指定だけでは動くか分からないので、動かしてみる
      const before = element.scrollTop
      element.scrollBy({ top, behavior: 'instant' })
      if (element.scrollTop !== before) return event.preventDefault()
    }
  }
}

declare global {
  var drawing: Drawing | undefined
}

globalThis.drawing ??= new Drawing()
