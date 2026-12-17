/** 描いた線とツールバーを入れる要素。撮影の固定要素探しからは外す。 */
export const HOST_TAG = 'draw-and-save'

/** インラインの style を上書きし、元に戻す関数を返す。 */
export function override(element: HTMLElement | SVGElement, styles: Record<string, string>): () => void {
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

/** shadow DOM の中も含めた、ページ自身の要素。 */
export function* allElements(root: Document | ShadowRoot = document): Generator<HTMLElement | SVGElement> {
  for (const element of root.querySelectorAll('*')) {
    if (element.localName === HOST_TAG) continue
    if (element instanceof SVGElement) yield element
    if (!(element instanceof HTMLElement)) continue
    yield element
    const shadow = chrome.dom.openOrClosedShadowRoot(element)
    if (shadow) yield* allElements(shadow)
  }
}

export const scrollRange = (element: Element) => element.scrollHeight - element.clientHeight

/** ページ自体か、ページ自体がほとんど動かないなら、画面の主役になっている内側のスクロール領域。 */
export function pickScroller(): Element {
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

export const isRootScroller = (scroller: Element) => scroller === document.scrollingElement

/** スクロールで中身が動く範囲（ビューポートの座標）。 */
export function scrollerClip(scroller: Element): DOMRect {
  if (isRootScroller(scroller)) return new DOMRect(0, 0, innerWidth, innerHeight)
  const { left, top } = scroller.getBoundingClientRect()
  const x = Math.max(left + scroller.clientLeft, 0)
  const y = Math.max(top + scroller.clientTop, 0)
  const right = Math.min(left + scroller.clientLeft + scroller.clientWidth, innerWidth)
  const bottom = Math.min(top + scroller.clientTop + scroller.clientHeight, innerHeight)
  return new DOMRect(x, y, right - x, bottom - y)
}
