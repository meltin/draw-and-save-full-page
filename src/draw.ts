import styles from './draw.css'
import { HOST_TAG, isRootScroller, override, pickScroller, scrollerClip, scrollRange } from './dom.ts'
import { commit, createHistory, type History, redo, undo } from './history.ts'
import type { BackgroundMessage } from './messages.ts'
import {
  constrain,
  HIGHLIGHTER_OPACITY,
  HIGHLIGHTER_SCALE,
  type Point,
  shapePath,
  type ShapeTool,
  textSize,
} from './shapes.ts'
import { type Command, type Style, type Tool, Toolbar, toolForKey } from './toolbar.ts'

const STYLE_KEY = 'style'
const DEFAULT_STYLE: Style = { color: '#FF3B30', highlighter: '#FFCC00', width: 4 }
const SVG = 'http://www.w3.org/2000/svg'

type Layer = 'page' | 'scroller'
/** 描いた場所の下にあった要素と、そのときの位置。あとで動いたら、描いたものも一緒に動かす。 */
type Anchor = { element: Element; origin: Point }
type Mark = { element: HTMLElement | SVGSVGElement; layer: Layer; anchor: Anchor | null }
type Draft = { tool: ShapeTool; layer: Layer; element: SVGSVGElement; path: SVGPathElement; width: number; points: Point[] }

const createDiv = (className: string) => {
  const element = document.createElement('div')
  element.className = className
  return element
}

const isEditable = (target: EventTarget | undefined) =>
  target instanceof HTMLElement && (target.isContentEditable || target.matches('input, textarea, select'))

/** その場所で、ホイールの向きに動かせる要素。 */
function findScrollable(x: number, y: number, deltaY: number): Element | undefined {
  for (let element = pageElementAt(x, y); element; element = element.parentElement) {
    const canMove = deltaY < 0 ? element.scrollTop > 0 : element.scrollTop < scrollRange(element) - 1
    if (canMove && ['auto', 'scroll'].includes(getComputedStyle(element).overflowY)) return element
  }
}

const pageElementAt = (x: number, y: number): Element | null =>
  document.elementsFromPoint(x, y).find((element) => element.localName !== HOST_TAG) ?? null

class Drawing {
  readonly #host = document.createElement(HOST_TAG)
  readonly #root = this.#host.attachShadow({ mode: 'open' })
  readonly #layers = { page: createDiv('layer'), scroller: createDiv('layer') }
  readonly #viewport = createDiv('viewport')
  readonly #surface = createDiv('surface')
  readonly #toolbar = new Toolbar({
    pick: (tool) => this.#pick(tool),
    run: (command) => this.#run(command),
    restyle: (style) => this.#restyle(style),
  })
  readonly #resize = new ResizeObserver(() => this.#align())
  #scroller = pickScroller()
  #scrollRange = -1
  #history = createHistory<readonly Mark[]>([])
  #tool: Tool = 'pen'
  #style = DEFAULT_STYLE
  #optionsOpen = true
  #draft: Draft | null = null
  #editor: { element: HTMLTextAreaElement; layer: Layer } | null = null
  #listeners: AbortController | null = null
  #showScrollbar: (() => void) | null = null

  constructor() {
    // 拡張を入れ直すと、前の分が動かないまま残っている
    for (const stale of document.querySelectorAll(HOST_TAG)) stale.remove()
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(styles)
    this.#root.adoptedStyleSheets = [sheet]
    this.#viewport.append(this.#layers.scroller)
    this.#root.append(this.#layers.page, this.#viewport, this.#surface, this.#toolbar.element)
    this.#surface.addEventListener('pointerdown', (event) => this.#begin(event))
    this.#surface.addEventListener('wheel', (event) => this.#scrollThrough(event), { passive: false })
    this.#surface.addEventListener('mousedown', (event) => event.preventDefault())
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
    window.addEventListener('resize', () => this.#align(), { signal })
    window.addEventListener('scroll', () => this.#track(), { capture: true, passive: true, signal })
    this.#resize.observe(document.documentElement)
    this.#resize.observe(this.#scroller)
    if (document.body) this.#resize.observe(document.body)
    this.#optionsOpen = true
    this.#applyTool()
    this.#align()
  }

  /** 描いたものは捨てずに隠す。もう一度開くと戻る。 */
  close(): void {
    this.#finishText()
    this.#cancelDraft()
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
    this.#surface.hidden = true
    this.#toolbar.element.hidden = true
  }

  /** clip は、2 枚目以降で内側のスクロール領域だけを写すときの範囲。 */
  beforeShot(clip: DOMRect | null): void {
    this.#align()
    // 枠の側に描いたものが領域にかかっていると、撮るたびに繰り返し写るので、領域の外だけを見せる
    const origin = this.#host.getBoundingClientRect()
    const outside = 1e5
    this.#layers.page.style.clipPath = clip
      ? `path(evenodd, "M-${outside} -${outside}H${outside}V${outside}H-${outside}z` +
        `M${clip.left - origin.left} ${clip.top - origin.top}h${clip.width}v${clip.height}h-${clip.width}z")`
      : ''
  }

  endCapture(): void {
    this.#layers.page.style.clipPath = ''
    this.#surface.hidden = this.#tool === 'browse'
    this.#toolbar.element.hidden = false
  }

  async #loadStyle(): Promise<void> {
    const { [STYLE_KEY]: saved } = await chrome.storage.local.get<{ [STYLE_KEY]?: Partial<Style> }>(STYLE_KEY)
    this.#style = { ...DEFAULT_STYLE, ...saved }
    this.#render()
  }

  #render(): void {
    const { past, present, future } = this.#history
    this.#toolbar.update({
      tool: this.#tool,
      style: this.#style,
      optionsOpen: this.#optionsOpen,
      canUndo: past.length > 0,
      canRedo: future.length > 0,
      isEmpty: present.length === 0,
    })
  }

  #setHistory(history: History<readonly Mark[]>): void {
    this.#history = history
    for (const layer of ['page', 'scroller'] as const) {
      this.#layers[layer].replaceChildren(
        ...history.present.filter((mark) => mark.layer === layer).map(({ element }) => element),
      )
    }
    this.#align()
    this.#render()
  }

  #add(element: Mark['element'], layer: Layer, bounds: DOMRect): void {
    const mark = { element, layer, anchor: this.#findAnchor(bounds, layer) }
    this.#setHistory(commit(this.#history, [...this.#history.present, mark]))
  }

  #pick(tool: Tool): void {
    this.#finishText()
    // 選択中のツールをもう一度押すと、色と太さの帯を出し入れする
    this.#optionsOpen = tool !== this.#tool || !this.#optionsOpen
    this.#tool = tool
    this.#applyTool()
  }

  #applyTool(): void {
    const tool = this.#tool
    this.#surface.hidden = tool === 'browse'
    this.#surface.classList.toggle('text-tool', tool === 'text')
    // ページの入力欄に残ったままだと、1 文字キーがそこに入ってしまう
    if (tool !== 'browse' && document.activeElement instanceof HTMLElement) document.activeElement.blur()
    this.#render()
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
      case 'save': {
        const message: BackgroundMessage = { to: 'background', type: 'openPopup' }
        void chrome.runtime.sendMessage(message)
        return
      }
      case 'close':
        return this.close()
    }
  }

  #restyle(style: Partial<Style>): void {
    this.#style = { ...this.#style, ...style }
    void chrome.storage.local.set({ [STYLE_KEY]: this.#style })
    this.#render()
  }

  #onKey(event: KeyboardEvent): void {
    // 日本語の変換中の Esc や文字は、変換のもの
    if (event.isComposing || this.#toolbar.element.hidden) return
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
    if (event.metaKey || event.ctrlKey) {
      if (event.key.toLowerCase() !== 'z') return false
      this.#run(event.shiftKey ? 'redo' : 'undo')
      return true
    }
    if (event.key === 'Escape') {
      if (this.#draft) this.#cancelDraft()
      else this.close()
      return true
    }
    // かな入力のままでも効くように、英字でなければ押した場所で見る
    const tool = event.shiftKey ? undefined : toolForKey(/^[a-z]$/i.test(event.key) ? event.key : event.code.slice(3))
    if (!tool) return false
    if (tool !== this.#tool) this.#pick(tool)
    return true
  }

  #layerAt({ clientX, clientY }: MouseEvent): Layer {
    if (isRootScroller(this.#scroller)) return 'page'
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
    if (this.#tool === 'text') return this.#startText(event)
    if (this.#tool === 'browse') return
    this.#draft = this.#createDraft(this.#tool, this.#layerAt(event), event)
    this.#follow(event)
  }

  #createDraft(tool: ShapeTool, layer: Layer, event: PointerEvent): Draft {
    const isHighlighter = tool === 'highlighter'
    const color = isHighlighter ? this.#style.highlighter : this.#style.color
    const width = this.#style.width * (isHighlighter ? HIGHLIGHTER_SCALE : 1)
    const element = document.createElementNS(SVG, 'svg')
    const path = document.createElementNS(SVG, 'path')
    const isFilled = tool === 'arrow'
    const attributes = {
      fill: isFilled ? color : 'none',
      stroke: color,
      'stroke-width': String(isFilled ? 1 : width),
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      opacity: String(isHighlighter ? HIGHLIGHTER_OPACITY : 1),
    }
    for (const [name, value] of Object.entries(attributes)) path.setAttribute(name, value)
    element.setAttribute('class', 'mark')
    element.append(path)
    this.#layers[layer].append(element)
    return { tool, layer, element, path, width, points: [this.#toLayer(event, layer)] }
  }

  #follow({ pointerId }: PointerEvent): void {
    const controller = new AbortController()
    const { signal } = controller
    this.#surface.setPointerCapture(pointerId)
    this.#surface.addEventListener('pointermove', (event) => this.#extend(event), { signal })
    this.#surface.addEventListener(
      'pointerup',
      (event) => {
        controller.abort()
        this.#extend(event)
        this.#finishDraft()
      },
      { signal },
    )
    this.#surface.addEventListener(
      'pointercancel',
      () => {
        controller.abort()
        this.#cancelDraft()
      },
      { signal },
    )
  }

  #extend(event: PointerEvent): void {
    const draft = this.#draft
    const start = draft?.points[0]
    if (!draft || !start) return
    const { tool, layer } = draft
    const latest = this.#toLayer(event, layer)
    if (event.shiftKey) draft.points = [start, constrain(tool, start, latest)]
    else if (tool === 'arrow' || tool === 'rectangle') draft.points = [start, latest]
    else {
      // http のページには getCoalescedEvents がない
      const passed = (event.getCoalescedEvents?.() ?? []).map((each) => this.#toLayer(each, layer))
      draft.points = [...draft.points, ...(passed.length > 0 ? passed : [latest])]
    }
    draft.path.setAttribute('d', shapePath(tool, draft.points, draft.width))
  }

  #finishDraft(): void {
    const draft = this.#draft
    if (!draft) return
    this.#draft = null
    const xs = draft.points.map(({ x }) => x)
    const ys = draft.points.map(({ y }) => y)
    const left = Math.min(...xs)
    const top = Math.min(...ys)
    const bounds = new DOMRect(left, top, Math.max(...xs) - left, Math.max(...ys) - top)
    // 押しただけの矢印や四角は、見えないものが残るだけなので捨てる
    const isDot = Math.max(bounds.width, bounds.height) < 3
    if (isDot && (draft.tool === 'arrow' || draft.tool === 'rectangle')) draft.element.remove()
    else this.#add(draft.element, draft.layer, bounds)
  }

  #cancelDraft(): void {
    this.#draft?.element.remove()
    this.#draft = null
  }

  #startText(event: PointerEvent): void {
    const layer = this.#layerAt(event)
    const { x, y } = this.#toLayer(event, layer)
    const element = document.createElement('textarea')
    element.className = 'text'
    element.rows = 1
    element.spellcheck = false
    element.ariaLabel = chrome.i18n.getMessage('tool_text')
    const size = textSize(this.#style.width)
    element.style.color = this.#style.color
    element.style.fontSize = `${size}px`
    element.style.left = `${x}px`
    element.style.top = `${y - size * 0.65}px`
    this.#editor = { element, layer }
    this.#layers[layer].append(element)
    element.focus({ preventScroll: true })
  }

  #finishText(): void {
    if (!this.#editor) return
    const { element: editor, layer } = this.#editor
    this.#editor = null
    const bounds = editor.getBoundingClientRect()
    const origin = this.#origin(layer)
    editor.remove()
    if (editor.value.trim() === '') return
    const element = createDiv('text')
    element.textContent = editor.value
    element.style.cssText = editor.style.cssText
    this.#add(element, layer, new DOMRect(bounds.left - origin.x, bounds.top - origin.y, bounds.width, bounds.height))
  }

  #findAnchor(bounds: DOMRect, layer: Layer): Anchor | null {
    const origin = this.#origin(layer)
    const x = origin.x + bounds.left + bounds.width / 2
    const y = origin.y + bounds.top + bounds.height / 2
    const element = pageElementAt(x, y)
    if (!element || element.contains(document.body)) return null
    // 内側の領域の中身は、枠の側に描いたものの手がかりにならない。逆も同じ
    if (!isRootScroller(this.#scroller) && this.#scroller.contains(element) !== (layer === 'scroller')) return null
    // 画面に貼りついたものの上に描いたときは、ページの位置に置いたままにする
    for (let parent: Element | null = element; parent && parent !== this.#scroller; parent = parent.parentElement) {
      if (['fixed', 'sticky'].includes(getComputedStyle(parent).position)) return null
    }
    const { left, top } = element.getBoundingClientRect()
    return { element, origin: { x: left - origin.x, y: top - origin.y } }
  }

  /** 画像が遅れて入るなどでページの中身が動いたら、描いたものも付いていかせる。 */
  #align(): void {
    this.#track()
    for (const { element, layer, anchor } of this.#history.present) {
      const rect = anchor?.element.getBoundingClientRect()
      // 消えたり隠れたりした要素は、位置の手がかりにならない
      if (!anchor || !rect || (rect.width === 0 && rect.height === 0)) continue
      const origin = this.#origin(layer)
      const dx = rect.left - origin.x - anchor.origin.x
      const dy = rect.top - origin.y - anchor.origin.y
      element.style.translate = Math.hypot(dx, dy) < 0.5 ? '' : `${dx}px ${dy}px`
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
    const target = findScrollable(event.clientX, event.clientY, event.deltaY)
    if (!target || isRootScroller(target) || target === document.documentElement) return
    event.preventDefault()
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1
    target.scrollBy({ top: event.deltaY * unit, behavior: 'instant' })
  }
}

declare global {
  var drawing: Drawing | undefined
}

globalThis.drawing ??= new Drawing()
