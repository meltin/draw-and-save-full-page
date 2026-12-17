import type { Geometry, Step } from './messages.ts'

/** 描画が変わらなくなったとみなすまでの時間。撮影は 1 秒 2 回までなので、待っても全体は遅くならない。 */
const QUIET_MS = 400
const SETTLE_TIMEOUT_MS = 5_000
/** 下端の固定要素の影まで写すための余白。 */
const OVERLAY_MARGIN = 24
const SCROLL_KEYS = new Set([' ', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown'])

type Pinned = { edge: 'first' | 'last'; show: (() => void) | null }
type Seam = { element: Element; top: number; text: string }

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** 隠れたタブでは requestAnimationFrame が呼ばれないので、時間でも抜ける。 */
const nextPaint = () =>
  Promise.race([
    new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
    sleep(1_000),
  ])

function override(element: HTMLElement | SVGElement, styles: Record<string, string>): () => void {
  const { style } = element
  const original = element.getAttribute('style')
  const previous = Object.keys(styles).map((name) => ({
    name,
    value: style.getPropertyValue(name),
    priority: style.getPropertyPriority(name),
  }))
  for (const [name, value] of Object.entries(styles)) style.setProperty(name, value, 'important')
  const overridden = element.getAttribute('style')
  return () => {
    if (element.getAttribute('style') === overridden) {
      if (original === null) element.removeAttribute('style')
      else element.setAttribute('style', original)
      return
    }
    // 撮影中にページ側も style を変えていたら、こちらが変えた分だけを戻す
    for (const { name, value, priority } of previous) style.setProperty(name, value, priority)
    if (original === null && style.length === 0) element.removeAttribute('style')
  }
}

function* allElements(root: Document | ShadowRoot = document): Generator<HTMLElement | SVGElement> {
  for (const element of root.querySelectorAll('*')) {
    if (element instanceof SVGElement) yield element
    if (!(element instanceof HTMLElement)) continue
    yield element
    const shadow = chrome.dom.openOrClosedShadowRoot(element)
    if (shadow) yield* allElements(shadow)
  }
}

const offsetInParent = (element: Element) =>
  element.getBoundingClientRect().top - (element.parentElement?.getBoundingClientRect().top ?? 0)

const scrollRange = (element: Element) => element.scrollHeight - element.clientHeight

/** ページ自体か、ページ自体がほとんど動かないなら、画面の主役になっている内側のスクロール領域。 */
function pickScroller(): Element {
  const root = document.scrollingElement ?? document.documentElement
  if (scrollRange(root) >= innerHeight / 2) return root
  // html が visible のとき、body の overflow はビューポートのものになり、body 自身は動かない
  const bodyScrolls = getComputedStyle(document.documentElement).overflowY !== 'visible'
  const candidates = [...allElements()]
    .filter(
      (element) =>
        element !== document.documentElement &&
        (element !== document.body || bodyScrolls) &&
        scrollRange(element) > Math.max(scrollRange(root), element.clientHeight * 0.1) &&
        ['auto', 'scroll'].includes(getComputedStyle(element).overflowY),
    )
    .map((element) => {
      const rect = element.getBoundingClientRect()
      const width = Math.min(rect.right, innerWidth) - Math.max(rect.left, 0)
      const height = Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0)
      return { element, area: Math.max(width, 0) * Math.max(height, 0) }
    })
    .toSorted((a, b) => b.area - a.area)
  const best = candidates[0]
  return best && best.area >= innerWidth * innerHeight * 0.3 ? best.element : root
}

class PageCapture {
  readonly #scroller = pickScroller()
  readonly #isRoot = this.#scroller === document.scrollingElement
  readonly #pinned = new Map<HTMLElement | SVGElement, Pinned>()
  /** 先頭の画面で、入れ物の端に当たって止まっていた sticky と、その入れ物の中での位置。 */
  readonly #frozen = new Map<HTMLElement | SVGElement, number>()
  readonly #undo: (() => void)[] = []
  readonly #paused = new Set<Animation>()
  #size = { width: innerWidth, height: innerHeight }
  #clip = new DOMRect()
  #seam: Seam | null = null
  #isFirst = true
  #shotTop = 0
  /** 直前の撮影のスクロール位置と、その中身が出力のどこに来るか。 */
  #last = { scrollTop: 0, offset: 0 }
  #step: Step = { offset: 0, overlayTop: null, atEnd: false, progress: 0 }

  async begin(): Promise<Geometry | 'pinchZoom'> {
    if (visualViewport && Math.abs(visualViewport.scale - 1) > 0.01) return 'pinchZoom'
    const windowPosition = { left: scrollX, top: scrollY, behavior: 'instant' } as const
    const { scrollLeft: left, scrollTop: top } = this.#scroller
    this.#undo.push(() => {
      this.#scroller.scrollTo({ left, top, behavior: 'instant' })
      window.scrollTo(windowPosition)
    })
    this.#blockUserScroll()
    if (this.#scroller instanceof HTMLElement) {
      this.#undo.push(override(this.#scroller, { 'scrollbar-width': 'none', 'scroll-snap-type': 'none' }))
      if (!this.#isRoot) this.#scroller.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    }
    this.#moveTo(0)
    await this.#settle()
    this.#size = { width: innerWidth, height: innerHeight }
    this.#clip = this.#measureClip()
    await this.#present()
    return {
      innerWidth,
      devicePixelRatio,
      clip: this.#isRoot
        ? null
        : { x: this.#clip.x, y: this.#clip.y, width: this.#clip.width, height: this.#clip.height },
    }
  }

  step(): Step {
    return this.#step
  }

  /** 次の位置へ進む。前回の下端と 1px だけ重ねる。 */
  async advance(): Promise<Step> {
    this.#isFirst = false
    const target = this.#last.scrollTop + Math.floor(this.#clip.height) - 1
    this.#moveTo(target)
    await this.#settle()
    // 前回の下端にあった要素が動いていたら（遅れて入った広告など）、その分だけ追いかける
    for (let attempt = 0; attempt < 3; attempt++) {
      const wanted = Math.min(target + this.#seamShift(), scrollRange(this.#scroller))
      if (Math.abs(this.#scroller.scrollTop - wanted) <= 1) break
      this.#moveTo(wanted)
      await this.#settle()
    }
    await this.#present()
    return this.#step
  }

  /** 撮影の間に動いたので、落ち着かせて同じ所からやり直す。 */
  async retry(): Promise<Step> {
    await this.#settle()
    await this.#present()
    return this.#step
  }

  /** 撮影の前後で動いていなければ、その位置で確定する。 */
  confirm(): 'ok' | 'moved' | 'resized' {
    if (innerWidth !== this.#size.width || innerHeight !== this.#size.height) return 'resized'
    if (Math.abs(this.#scroller.scrollTop - this.#shotTop) > 0.01) return 'moved'
    this.#last = { scrollTop: this.#scroller.scrollTop, offset: this.#step.offset }
    this.#seam = this.#findSeam()
    return 'ok'
  }

  restore(): void {
    for (const { show } of this.#pinned.values()) show?.()
    this.#pinned.clear()
    this.#frozen.clear()
    for (const undo of this.#undo.splice(0).toReversed()) undo()
    for (const animation of this.#paused) if (animation.playState === 'paused') animation.play()
    this.#paused.clear()
  }

  /** 固定要素を出し分けて、撮れる状態にする。 */
  async #present(): Promise<void> {
    const isFirst = this.#isFirst
    this.#neutralize()
    const { scrollTop, scrollHeight, clientHeight } = this.#scroller
    const moved = scrollTop > this.#last.scrollTop + 0.5
    const atEnd = scrollTop >= scrollHeight - clientHeight - 1 || (!isFirst && !moved)
    const shift = isFirst ? 0 : this.#seamShift()
    const overlayTop = this.#showPinned(isFirst, atEnd)
    // 出し分けで始まった transition の途中を撮らない
    this.#freezeAnimations()
    this.#step = {
      offset: isFirst ? 0 : Math.max(this.#last.offset, this.#last.offset + scrollTop - this.#last.scrollTop - shift),
      overlayTop,
      atEnd,
      progress: Math.min((scrollTop + clientHeight) / scrollHeight, 1),
    }
    await nextPaint()
    this.#shotTop = this.#scroller.scrollTop
  }

  #moveTo(top: number): void {
    this.#scroller.scrollTo({ top, behavior: 'instant' })
  }

  #measureClip(): DOMRect {
    if (this.#isRoot) return new DOMRect(0, 0, innerWidth, innerHeight)
    const { left, top } = this.#scroller.getBoundingClientRect()
    const x = Math.max(left + this.#scroller.clientLeft, 0)
    const y = Math.max(top + this.#scroller.clientTop, 0)
    const right = Math.min(left + this.#scroller.clientLeft + this.#scroller.clientWidth, innerWidth)
    const bottom = Math.min(top + this.#scroller.clientTop + this.#scroller.clientHeight, innerHeight)
    return new DOMRect(x, y, right - x, bottom - y)
  }

  #blockUserScroll(): void {
    const controller = new AbortController()
    const options = { capture: true, passive: false, signal: controller.signal }
    window.addEventListener('wheel', (event) => event.preventDefault(), options)
    window.addEventListener('touchmove', (event) => event.preventDefault(), options)
    window.addEventListener(
      'keydown',
      (event) => {
        if (SCROLL_KEYS.has(event.key)) event.preventDefault()
      },
      options,
    )
    this.#undo.push(() => controller.abort())
  }

  /** 見えている画像が読み込まれ、高さと位置が変わらなくなるまで待つ。 */
  async #settle(): Promise<void> {
    this.#neutralize()
    const deadline = performance.now() + SETTLE_TIMEOUT_MS
    let previous = ''
    let quietSince = performance.now()
    while (performance.now() < deadline) {
      this.#freezeAnimations()
      const images = this.#visibleImages()
      const current = [this.#scroller.scrollHeight, this.#scroller.scrollTop, images.length].join()
      if (current !== previous || images.some((image) => !image.complete)) {
        previous = current
        quietSince = performance.now()
      } else if (performance.now() - quietSince >= QUIET_MS) break
      await sleep(50)
    }
    // complete でもデコード前だと、最初のフレームには空白で写る
    await Promise.race([
      Promise.allSettled(this.#visibleImages().map((image) => image.decode())),
      sleep(Math.max(deadline - performance.now(), 0)),
    ])
  }

  #visibleImages(): HTMLImageElement[] {
    return [...document.images].filter((image) => {
      // 寸法の指定がない画像は、読み込むまで大きさが 0 なので、大きさでは絞らない
      const { top, bottom } = image.getBoundingClientRect()
      return bottom > 0 && top < innerHeight
    })
  }

  /** すぐ終わる動きは終わらせ、続く動きは止める。つなぎ目で絵が変わらないようにするため。 */
  #freezeAnimations(): void {
    for (const animation of document.getAnimations()) {
      if (animation.playState !== 'running' || animation.timeline !== document.timeline) continue
      const end = Number(animation.effect?.getComputedTiming().endTime ?? 0)
      if (animation.playbackRate > 0 && end - Number(animation.currentTime ?? 0) <= 2_000) animation.finish()
      else {
        animation.pause()
        this.#paused.add(animation)
      }
    }
  }

  /** 画面に貼りつく要素を探す。スクロールの途中で貼りつくものもあるので、毎回調べ直す。 */
  #neutralize(): void {
    for (const [element, { show }] of this.#pinned) {
      if (['fixed', 'absolute'].includes(getComputedStyle(element).position)) continue
      show?.()
      this.#pinned.delete(element)
    }
    for (const element of allElements()) {
      const style = getComputedStyle(element)
      if (style.display === 'none') continue
      if (style.position === 'sticky' && (style.top !== 'auto' || style.bottom !== 'auto')) this.#unstick(element)
      if (style.backgroundAttachment.includes('fixed')) {
        this.#undo.push(override(element, { 'background-attachment': 'scroll' }))
      }
      if (style.contentVisibility === 'auto') {
        this.#undo.push(override(element, { 'content-visibility': 'visible' }))
      }
      if (!this.#isPinnedElement(element, style) || this.#isInsidePinned(element)) continue
      const { top } = element.getBoundingClientRect()
      this.#pinned.set(element, { edge: top < innerHeight / 2 ? 'first' : 'last', show: null })
    }
    for (const [element, offset] of this.#frozen) {
      const correction = offset - offsetInParent(element)
      const top = Number.parseFloat(element.style.top) + correction
      if (Math.abs(correction) > 0.1) element.style.setProperty('top', `${top}px`, 'important')
    }
  }

  /** sticky を本来の位置に戻す。 */
  #unstick(element: HTMLElement | SVGElement): void {
    const { bottom } = element.getBoundingClientRect()
    const before = offsetInParent(element)
    const isStuckToBottom = bottom <= innerHeight
    this.#undo.push(override(element, { top: 'auto', bottom: 'auto' }))
    const shift = before - offsetInParent(element)
    if (!this.#isFirst || isStuckToBottom || Math.abs(shift) < 0.5) return
    // align-self: flex-end と bottom の組み合わせなど、本来の位置が入れ物の末尾にある縦長の列。
    // 先頭で見えていた位置に置かないと、ページが伸びるたびに動いて何度も写る。
    this.#undo.push(override(element, { position: 'relative', top: `${shift}px` }))
    this.#frozen.set(element, before)
  }

  #isPinnedElement(element: HTMLElement | SVGElement, { position, zIndex }: CSSStyleDeclaration): boolean {
    if (element.contains(this.#scroller)) return false
    const rect = element.getBoundingClientRect()
    if (position === 'fixed') {
      // 祖先に transform などがあると、fixed でもページと一緒に動く
      if (element instanceof HTMLElement && element.offsetParent) return false
    } else if (position === 'absolute' && !this.#isRoot) {
      const clip = this.#measureClip()
      const overlaps =
        rect.bottom > clip.top && rect.top < clip.bottom && rect.right > clip.left && rect.left < clip.right
      if (this.#scroller.contains(element) || !overlaps) return false
    } else return false
    // 画面いっぱいの背景は、どの撮影にも要る
    const coversViewport =
      rect.left <= 0 && rect.top <= 0 && rect.right >= innerWidth && rect.bottom >= innerHeight
    return !(coversViewport && (zIndex === 'auto' || Number(zIndex) <= 0))
  }

  #isInsidePinned(element: Element): boolean {
    return this.#pinned.keys().some((pinned) => pinned.contains(element))
  }

  /** 上寄りの固定要素は最初、下寄りは最後の撮影にだけ出す。最後に出したものの上端を返す。 */
  #showPinned(isFirst: boolean, isLast: boolean): number | null {
    for (const [element, pinned] of this.#pinned) {
      const visible = pinned.edge === 'first' ? isFirst : isLast
      if (visible) {
        pinned.show?.()
        pinned.show = null
      } else {
        // 子が visibility を上書きしていても消えるように opacity を使う
        pinned.show ??= override(element, { opacity: '0', transition: 'none' })
      }
    }
    const tops = isLast
      ? [...this.#pinned]
          .filter(([, { edge }]) => edge === 'last')
          .map(([element]) => element.getBoundingClientRect())
          .filter(({ width, height }) => width > 0 && height > 0)
          .map(({ top }) => Math.max(top - OVERLAY_MARGIN, 0))
      : []
    return tops.length > 0 ? Math.min(...tops) : null
  }

  #contentTop(element: Element): number {
    return element.getBoundingClientRect().top + this.#scroller.scrollTop
  }

  #findSeam(): Seam | null {
    const y = this.#clip.bottom - 2
    const elements = [0.25, 0.5, 0.75]
      .map((ratio) => document.elementFromPoint(this.#clip.left + this.#clip.width * ratio, y))
      .filter((element) => element !== null)
      .filter((element) => this.#scroller.contains(element) && !element.contains(this.#scroller))
      .filter((element) => element !== document.body && !this.#isInsidePinned(element))
      .map((element) => ({ element, top: this.#contentTop(element), text: element.textContent.slice(0, 200) }))
    return elements.toSorted((a, b) => b.top - a.top)[0] ?? null
  }

  /** 前回の下端にあった要素が、撮ったあとにどれだけ下へ動いたか。 */
  #seamShift(): number {
    if (!this.#seam) return 0
    const { element, top, text } = this.#seam
    // 仮想スクロールが要素を使い回すと、位置は当てにならない
    if (!element.isConnected || element.textContent.slice(0, 200) !== text) return 0
    const shift = this.#contentTop(element) - top
    return Math.abs(shift) < 0.5 || Math.abs(shift) > innerHeight * 2 ? 0 : shift
  }
}

declare global {
  var pageCapture: PageCapture | undefined
}

globalThis.pageCapture?.restore()
globalThis.pageCapture = new PageCapture()
