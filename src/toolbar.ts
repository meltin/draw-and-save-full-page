import arrowIcon from 'lucide-static/icons/move-up-right.svg'
import browseIcon from 'lucide-static/icons/mouse-pointer-2.svg'
import clearIcon from 'lucide-static/icons/trash-2.svg'
import closeIcon from 'lucide-static/icons/x.svg'
import gripIcon from 'lucide-static/icons/grip-vertical.svg'
import highlighterIcon from 'lucide-static/icons/highlighter.svg'
import penIcon from 'lucide-static/icons/pencil.svg'
import rectangleIcon from 'lucide-static/icons/square.svg'
import redoIcon from 'lucide-static/icons/redo-2.svg'
import saveIcon from 'lucide-static/icons/download.svg'
import textIcon from 'lucide-static/icons/type.svg'
import undoIcon from 'lucide-static/icons/undo-2.svg'
import { createIcon } from './icon.ts'
import { type ShapeTool, WIDTHS } from './shapes.ts'

export type Tool = 'browse' | ShapeTool | 'text'
export type Command = 'undo' | 'redo' | 'clear' | 'save' | 'close'

/** 次に描くものの見た目。蛍光ペンの色だけは別に持つ。 */
export type Style = { color: string; highlighter: string; width: number }

export type ToolbarState = {
  tool: Tool
  style: Style
  optionsOpen: boolean
  canUndo: boolean
  canRedo: boolean
  isEmpty: boolean
}

type Handlers = {
  pick: (tool: Tool) => void
  run: (command: Command) => void
  restyle: (style: Partial<Style>) => void
}

const isMac = navigator.platform.startsWith('Mac')
const TOOLS: { tool: Tool; icon: string; key: string }[] = [
  { tool: 'browse', icon: browseIcon, key: 'V' },
  { tool: 'pen', icon: penIcon, key: 'P' },
  { tool: 'highlighter', icon: highlighterIcon, key: 'H' },
  { tool: 'arrow', icon: arrowIcon, key: 'A' },
  { tool: 'rectangle', icon: rectangleIcon, key: 'R' },
  { tool: 'text', icon: textIcon, key: 'T' },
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
/** 画面の端からあける幅。縦は、ボタンの説明が入る分。 */
const EDGE = { x: 8, y: 40 }

const text = (key: string, ...values: string[]) => chrome.i18n.getMessage(key, values)

function createElement(tag: string, className: string, ...children: (Node | string)[]): HTMLElement {
  const element = document.createElement(tag)
  element.className = className
  element.append(...children)
  return element
}

const createSeparator = () => createElement('span', 'separator')

type ButtonOptions = { label: string; key?: string; content: (Node | string)[]; className?: string; tip?: boolean }

function createButton({ label, key, content, className = '', tip = true }: ButtonOptions, onClick: () => void) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = className
  button.ariaLabel = label
  button.append(...content)
  if (tip) {
    const bubble = createElement('span', 'tip', label, ...(key ? [createElement('kbd', '', key)] : []))
    bubble.ariaHidden = 'true'
    button.append(bubble)
  }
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
  readonly #handlers: Handlers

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
    const save = createButton(
      { label: text('save'), content: [createIcon(saveIcon), text('save')], className: 'labelled', tip: false },
      () => handlers.run('save'),
    )
    const [browse, ...drawing] = this.#tools.values()
    if (!browse) throw new Error('no tools')
    const grip = createElement('span', 'grip', createIcon(gripIcon))
    this.#bar.role = 'toolbar'
    this.#bar.ariaLabel = text('toolbar')
    this.#bar.append(
      grip,
      browse,
      createSeparator(),
      ...drawing,
      createSeparator(),
      this.#undo,
      this.#redo,
      this.#clear,
      createSeparator(),
      save,
      command('close', closeIcon, 'Esc'),
    )
    this.element.append(this.#options, this.#bar)
    // 押しても、ページや入力中の文字からフォーカスを奪わない
    this.element.addEventListener('mousedown', (event) => event.preventDefault())
    this.element.addEventListener('pointerdown', (event) => {
      if (event.button === 0 && event.target instanceof Element && !event.target.closest('button')) this.#drag(event)
    })
  }

  update(state: ToolbarState): void {
    for (const [tool, button] of this.#tools) button.ariaPressed = String(tool === state.tool)
    this.#undo.disabled = !state.canUndo
    this.#redo.disabled = !state.canRedo
    this.#clear.disabled = state.isEmpty
    const isOpen = state.optionsOpen && state.tool !== 'browse'
    if (isOpen) this.#renderOptions(state)
    this.#options.classList.toggle('closed', !isOpen)
  }

  #renderOptions({ tool, style }: ToolbarState): void {
    const key = tool === 'highlighter' ? 'highlighter' : 'color'
    const isText = tool === 'text'
    const colors = COLORS.map(({ color, name }) => {
      const button = createButton({ label: text(`color_${name}`), content: [], className: 'swatch', tip: false }, () =>
        this.#handlers.restyle({ [key]: color }),
      )
      button.style.setProperty('--color', color)
      button.ariaPressed = String(style[key] === color)
      return button
    })
    const widths = WIDTHS.map((width, index) => {
      const sample = createElement('span', isText ? 'letter' : 'dot', isText ? 'A' : '')
      sample.style.setProperty('--size', `${(isText ? LETTER_SIZES : DOT_SIZES)[index]}px`)
      const label = text(isText ? 'textSize' : 'width', String(index + 1))
      const button = createButton({ label, content: [sample], tip: false }, () => this.#handlers.restyle({ width }))
      button.ariaPressed = String(style.width === width)
      return button
    })
    this.#options.replaceChildren(...colors, createSeparator(), ...widths)
    this.#options.role = 'group'
    this.#options.ariaLabel = text('options')
    this.#alignOptions(tool)
  }

  /** 帯を、選んだツールのボタンの位置から始める。ツールバーからはみ出すなら、終わりにそろえる。 */
  #alignOptions(tool: Tool): void {
    const start = (this.#tools.get(tool)?.offsetLeft ?? 0) - 6
    const limit = this.#bar.offsetWidth - this.#options.offsetWidth
    this.#options.style.marginLeft = `${Math.max(Math.min(start, limit), 0)}px`
  }

  #drag(start: PointerEvent): void {
    const { left, top, width, height } = this.element.getBoundingClientRect()
    const controller = new AbortController()
    const { signal } = controller
    this.element.setPointerCapture(start.pointerId)
    this.element.classList.add('dragging')
    const move = ({ clientX, clientY }: PointerEvent) => {
      const x = Math.min(Math.max(left + clientX - start.clientX, EDGE.x), innerWidth - width - EDGE.x)
      const y = Math.min(Math.max(top + clientY - start.clientY, EDGE.y), innerHeight - height - EDGE.y)
      // 帯と説明は、広く空いているほうへ出す
      const below = y + height / 2 < innerHeight / 2
      this.element.classList.toggle('below', below)
      // 近いほうの辺から測り、ウィンドウの大きさが変わっても画面の外に出ないようにする
      Object.assign(this.element.style, {
        left: `${((x + width / 2) / innerWidth) * 100}%`,
        top: below ? `${y}px` : 'auto',
        bottom: below ? 'auto' : `${innerHeight - y - height}px`,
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
