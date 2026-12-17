/** lucide の SVG を、その場の文字の色で出る要素にする。 */
export function createIcon(source: string): Node {
  const svg = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement
  svg.setAttribute('class', 'icon')
  svg.setAttribute('aria-hidden', 'true')
  return document.importNode(svg, true)
}
