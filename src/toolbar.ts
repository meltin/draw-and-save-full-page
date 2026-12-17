import arrowIcon from 'lucide-static/icons/move-up-right.svg'
import clearIcon from 'lucide-static/icons/trash-2.svg'
import closeIcon from 'lucide-static/icons/x.svg'
import gripIcon from 'lucide-static/icons/grip-horizontal.svg'
import pdfIcon from 'lucide-static/icons/file-text.svg'
import pngIcon from 'lucide-static/icons/image.svg'
import highlighterIcon from 'lucide-static/icons/highlighter.svg'
import mosaicIcon from 'lucide-static/icons/grid-3x3.svg'
import penIcon from 'lucide-static/icons/pencil.svg'
import rectangleIcon from 'lucide-static/icons/square.svg'
import redoIcon from 'lucide-static/icons/redo-2.svg'
import saveIcon from 'lucide-static/icons/download.svg'
import selectIcon from 'lucide-static/icons/mouse-pointer-2.svg'
import spotlightIcon from 'lucide-static/icons/focus.svg'
import textIcon from 'lucide-static/icons/type.svg'
import undoIcon from 'lucide-static/icons/undo-2.svg'
import counterIcon from './counter.svg'
import { createIcon } from './icon.ts'
import type { Format } from './messages.ts'
import { type DrawTool, WIDTHS } from './shapes.ts'

export type Tool = 'select' | DrawTool
export type Command = 'undo' | 'redo' | 'clear' | 'close'

/** 次に描くものの見た目。蛍光ペンの色だけは別に持つ。 */
export type Style = { color: string; highlighter: string; width: number }

export type ToolbarState = {
  tool: Tool
  /** 帯で色と太さを変える相手。なければ帯を出さない。 */
  target: DrawTool | undefined
  style: Style
  canUndo: boolean
  canRedo: boolean
  isEmpty: boolean
}

type Handlers = {
  pick: (tool: Tool) => void
  run: (command: Command) => void
  restyle: (style: Partial<Style>) => void
  save: (format: Format) => void
}

const isMac = navigator.platform.startsWith('Mac')
const TOOLS: { tool: Tool; icon: string; key: string }[] = [
  { tool: 'select', icon: selectIcon, key: 'V' },
  { tool: 'pen', icon: penIcon, key: 'P' },
  { tool: 'highlighter', icon: highlighterIcon, key: 'H' },
  { tool: 'arrow', icon: arrowIcon, key: 'A' },
  { tool: 'rectangle', icon: rectangleIcon, key: 'R' },
  { tool: 'text', icon: textIcon, key: 'T' },
  { tool: 'counter', icon: counterIcon, key: 'N' },
  { tool: 'mosaic', icon: mosaicIcon, key: 'M' },
  { tool: 'spotlight', icon: spotlightIcon, key: 'S' },
]
export const toolForKey = (key: string) => TOOLS.find((tool) => tool.key === key.toUpperCase())?.tool

const COLORS = [
  { color: '#FF3B30', name: 'red' },
  { color: '#FF9500', name: 'orange' },
  { color: '#FFCC00', name: 'yellow' },
  { color: '#34C759', name: 'green' },
  { color: '#007AFF', name: 'blue' },
  { color: '#FFFFFF', name: 'white' },
]
const DOT_SIZES = [4, 7, 10, 14, 18]
const LETTER_SIZES = [10, 13, 16, 19, 22]
/** 画面の端からあける幅。 */
const EDGE = 12

const text = (key: string, ...values: string[]) => chrome.i18n.getMessage(key, values)

function createElement(tag: string, className: string, ...children: (Node | string)[]): HTMLElement {
  const element = document.createElement(tag)
  element.className = className
  element.append(...children)
  return element
}

const createSeparator = () => createElement('span', 'separator')

type ButtonOptions = { label: string; key?: string; content: (Node | string)[]; className?: string }

function createButton({ label, key, content, className = '' }: ButtonOptions, onClick: () => void) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.ariaLabel = label
  button.append(...content)
  const tip = createElement('span', 'tip', label, ...(key ? [createElement('kbd', '', key)] : []))
  tip.ariaHidden = 'true'
  button.append(tip)
  button.addEventListener('click', onClick)
  return button
}

export class Toolbar {
  readonly element = createElement('div', 'dock')
  readonly #options = createElement('div', 'panel options')
  readonly #bar = createElement('div', 'panel bar')
  readonly #tools: Map<Tool, HTMLButtonElement>
  readonly #undo: HTMLButtonElement
  readonly #redo: HTMLButtonElement
  readonly #clear: HTMLButtonElement
  readonly #save: HTMLButtonElement
  readonly #handlers: Handlers
  #scale = 1

  constructor(handlers: Handlers) {
    this.#handlers = handlers
    this.#tools = new Map(
      TOOLS.map(({ tool, icon, key }) => [
        tool,
        createButton({ label: text(`tool_${tool}`), key, content: [createIcon(icon)] }, () => handlers.pick(tool)),
      ]),
    )
    const command = (name: Command, icon: string, key?: string) =>
      createButton({ label: text(name), key, content: [createIcon(icon)] }, () => handlers.run(name))
    this.#undo = command('undo', undoIcon, isMac ? '⌘Z' : 'Ctrl+Z')
    this.#redo = command('redo', redoIcon, isMac ? '⇧⌘Z' : 'Ctrl+Shift+Z')
    this.#clear = command('clear', clearIcon)
    this.#save = createButton({ label: text('save'), content: [createIcon(saveIcon)] }, () => this.#toggleFormats())
    this.#save.ariaExpanded = 'false'
    const buttons = [...this.#tools.values()]
    const grip = createElement('span', 'grip', createIcon(gripIcon))
    this.#bar.role = 'toolbar'
    this.#bar.ariaLabel = text('toolbar')
    this.#bar.append(
      grip,
      ...buttons.slice(0, 1),
      createSeparator(),
      ...buttons.slice(1, 6),
      createSeparator(),
      ...buttons.slice(6),
      createSeparator(),
      this.#undo,
      this.#redo,
      this.#clear,
      createSeparator(),
      this.#save,
      command('close', closeIcon, 'Esc'),
    )
    this.element.append(this.#options, this.#bar)
    // 押しても、ページや入力中の文字からフォーカスを奪わない
    this.element.addEventListener('mousedown', (event) => event.preventDefault())
    this.element.addEventListener('pointerdown', (event) => {
      if (event.button === 0 && event.target instanceof Element && !event.target.closest('button')) this.#drag(event)
    })
  }

  /** いま見えている、ツールバーと帯。 */
  get panels(): HTMLElement[] {
    return [this.#bar, this.#options].filter((panel) => panel.checkVisibility({ visibilityProperty: true }))
  }

  update(state: ToolbarState): void {
    for (const [tool, button] of this.#tools) button.ariaPressed = String(tool === state.tool)
    this.#undo.disabled = !state.canUndo
    this.#redo.disabled = !state.canRedo
    this.#clear.disabled = state.isEmpty
    const { tool, target, style } = state
    this.#save.ariaExpanded = 'false'
    if (target) this.#renderOptions(tool, target, style)
    this.#options.classList.toggle('closed', !target)
  }

  /** 保存する形式を、色や太さと同じ帯で選ぶ。 */
  #toggleFormats(): void {
    const isOpen = this.#save.ariaExpanded !== 'true'
    this.#save.ariaExpanded = String(isOpen)
    this.#options.classList.toggle('closed', !isOpen)
    if (!isOpen) return
    const formats = [
      { format: 'png', icon: pngIcon },
      { format: 'pdf', icon: pdfIcon },
    ] as const
    this.#show(
      text('heading'),
      this.#save,
      ...formats.map(({ format, icon }) => {
        const name = format.toUpperCase()
        return createButton({ label: name, content: [createIcon(icon), name], className: 'format' }, () => {
          this.#toggleFormats()
          this.#handlers.save(format)
        })
      }),
    )
  }

  /** 保存の結果を、保存ボタンの横に出す。 */
  showNote(note: string): void {
    const element = createElement('p', 'note', note)
    element.role = 'status'
    this.#options.classList.remove('closed')
    this.#show(text('heading'), this.#save, element)
  }

  #show(label: string, beside: HTMLElement | undefined, ...content: HTMLElement[]): void {
    this.#options.replaceChildren(...content)
    this.#options.role = 'group'
    this.#options.ariaLabel = label
    this.#align(beside)
  }

  #renderOptions(tool: Tool, target: DrawTool, style: Style): void {
    const key = target === 'highlighter' ? 'highlighter' : 'color'
    const isText = target === 'text'
    const widthLabel = isText ? 'textSize' : target === 'counter' ? 'size' : target === 'mosaic' ? 'strength' : 'width'
    const colors = COLORS.map(({ color, name }) => {
      const button = createButton({ label: text(`color_${name}`), content: [], className: 'swatch' }, () =>
        this.#handlers.restyle({ [key]: color }),
      )
      button.style.setProperty('--color', color)
      button.ariaPressed = String(style[key] === color)
      return button
    })
    const widths = WIDTHS.map((width, index) => {
      const sample = createElement('span', isText ? 'letter' : 'dot', isText ? 'A' : '')
      sample.style.setProperty('--size', `${(isText ? LETTER_SIZES : DOT_SIZES)[index]}px`)
      const label = text(widthLabel, String(index + 1))
      const button = createButton({ label, content: [sample] }, () => this.#handlers.restyle({ width }))
      button.ariaPressed = String(style.width === width)
      return button
    })
    // ぼかしに色はない
    const styles = target === 'mosaic' ? widths : [...colors, createSeparator(), ...widths]
    this.#show(text('options'), this.#tools.get(tool), ...styles)
  }

  /** 画面が低くてもすべてのボタンが見えるように、入りきらない分だけ縮める。 */
  fit(): void {
    const natural = this.#bar.getBoundingClientRect().height / this.#scale
    this.#scale = Math.min((innerHeight - EDGE * 2) / natural, 1)
    this.element.style.setProperty('--scale', String(this.#scale))
  }

  /** 帯を、そのボタンの位置から始める。ツールバーからはみ出すなら、終わりにそろえる。 */
  #align(beside: HTMLElement | undefined): void {
    const bar = this.#bar.getBoundingClientRect()
    const button = beside?.getBoundingClientRect()
    const limit = bar.height - this.#options.getBoundingClientRect().height
    const start = (button?.top ?? bar.top) - bar.top - 6
    this.#options.style.marginTop = `${Math.max(Math.min(start, limit), 0) / this.#scale}px`
  }

  #drag(start: PointerEvent): void {
    const { left, top, width, height } = this.#bar.getBoundingClientRect()
    const controller = new AbortController()
    const { signal } = controller
    this.element.setPointerCapture(start.pointerId)
    this.element.classList.add('dragging')
    const move = ({ clientX, clientY }: PointerEvent) => {
      const x = Math.min(Math.max(left + clientX - start.clientX, EDGE), innerWidth - width - EDGE)
      const y = Math.min(Math.max(top + clientY - start.clientY, EDGE), innerHeight - height - EDGE)
      // 帯と説明は、広く空いているほうへ出す
      const isLeft = x + width / 2 < innerWidth / 2
      this.element.classList.toggle('left', isLeft)
      // 近いほうの端から測り、ウィンドウの大きさが変わっても画面の外に出ないようにする
      Object.assign(this.element.style, {
        left: isLeft ? `${x}px` : 'auto',
        right: isLeft ? 'auto' : `${innerWidth - x - width}px`,
        top: `${((y + height / 2) / innerHeight) * 100}%`,
      })
    }
    const end = () => {
      this.element.classList.remove('dragging')
      controller.abort()
    }
    this.element.addEventListener('pointermove', move, { signal })
    this.element.addEventListener('pointerup', end, { signal })
    this.element.addEventListener('pointercancel', end, { signal })
  }
}
