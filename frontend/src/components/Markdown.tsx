import clsx from 'clsx'
import { Check, Copy } from 'lucide-react'
import { memo, useEffect, useRef, useState, type ComponentPropsWithoutRef } from 'react'
import { useTranslation } from 'react-i18next'
import ReactMarkdown from 'react-markdown'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize from 'rehype-sanitize'
import remarkGfm from 'remark-gfm'
import type { Processor } from 'unified'
import type { PluggableList } from 'unified'
import { copyText } from '../lib/clipboard'
import { rehypeVisibleUnknownHtml, schema } from '../lib/mdSafe'

// Raw HTML is accepted like in Obsidian, but only the tags in lib/mdSafe.ts and always sanitized (no scripts, handlers or
// classes; styles only as plain text and background colours). Tags we don't accept stay visible as text.
// Relative /api/files/... images are allowed.
/** A line indented with Tab or four spaces is not a code block here (it would be grey): Tab then "-" is a nested bullet. Fenced code still works. */
function noIndentedCode(this: Processor) {
  const data = this.data() as { micromarkExtensions?: unknown[] }
  ;(data.micromarkExtensions ||= []).push({ disable: { null: ['codeIndented'] } })
}
const REMARK = [remarkGfm, noIndentedCode]
const REHYPE: PluggableList = [rehypeVisibleUnknownHtml, rehypeRaw, [rehypeSanitize, schema]]

// Code highlighting is loaded the first time a code block with a language is shown (it is a big chunk).
let highlight: PluggableList | null = null
let loading: Promise<void> | null = null
const wantsHighlight = (md: string) => /(^|\n)[ \t]*(```|~~~)[ \t]*[\w+#.-]/.test(md)
function useHighlight(source: string): PluggableList {
  const want = wantsHighlight(source)
  const [, bump] = useState(0)
  useEffect(() => {
    if (!want || highlight) return
    loading ??= import('rehype-highlight').then((m) => {
      highlight = [[m.default, { detect: false, ignoreMissing: true }]]
    })
    let live = true
    void loading.then(() => live && bump((n) => n + 1))
    return () => {
      live = false
    }
  }, [want])
  return want && highlight ? highlight : []
}

type HastNode = { type: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] }

/** Numbers task-list checkboxes so a click can toggle the matching `- [ ]` in the source. */
function rehypeTaskIndex() {
  return (tree: HastNode) => {
    let i = 0
    const walk = (n: HastNode) => {
      if (n.type === 'element' && n.tagName === 'input' && n.properties?.type === 'checkbox') {
        n.properties.dataTaskIndex = i++
      }
      n.children?.forEach(walk)
    }
    walk(tree)
  }
}

const TASK_RE = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/gm

export function toggleTask(md: string, index: number): string {
  let i = -1
  return md.replace(TASK_RE, (m, a: string, c: string, b: string) => {
    i++
    return i === index ? a + (c === ' ' ? 'x' : ' ') + b : m
  })
}

/** The text inside a hast node, for the copy button. */
function hastText(n: unknown): string {
  const x = n as { type?: string; value?: string; children?: unknown[] }
  if (x.type === 'text') return x.value ?? ''
  return (x.children ?? []).map(hastText).join('')
}

/** A code block with a copy button in its top-right corner (always visible on touch screens). */
function CodeBlock({ node, children, ...p }: ComponentPropsWithoutRef<'pre'> & { node?: unknown }) {
  const { t } = useTranslation()
  const [done, setDone] = useState(false)
  const timer = useRef<number>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = async () => {
    if (!(await copyText(hastText(node).replace(/\n$/, '')))) return
    setDone(true)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setDone(false), 1500)
  }
  return (
    <div className="md-code">
      <pre {...p}>{children}</pre>
      <button type="button" className="md-copy" data-done={done || undefined} onClick={(e) => { e.stopPropagation(); void copy() }} title={t(done ? 'editor.copied' : 'editor.copyCode')} aria-label={t('editor.copyCode')}>
        {done ? <Check size={14} /> : <Copy size={14} />}
      </button>
    </div>
  )
}

export const Markdown = memo(function Markdown({
  source,
  onToggleTask,
  compact,
  className,
  fileBase,
}: {
  source: string
  onToggleTask?: (index: number) => void
  compact?: boolean
  className?: string
  /** serve this card's pictures and files from here instead of /api/files (a public board link) */
  fileBase?: string
}) {
  const hl = useHighlight(source)
  const file = (url: unknown) => (fileBase && typeof url === 'string' && url.startsWith('/api/files/') ? fileBase + url.slice('/api/files'.length) : (url as string | undefined))
  return (
    <div className={clsx('md prose prose-sm max-w-none dark:prose-invert', compact && 'md-compact', className)}>
      <ReactMarkdown
        remarkPlugins={REMARK}
        remarkRehypeOptions={{ allowDangerousHtml: true }}
        rehypePlugins={[...REHYPE, rehypeTaskIndex, ...hl]}
        components={{
          pre: CodeBlock,
          a: ({ node: _n, ...p }) => <a {...p} href={file(p.href)} target="_blank" rel="noopener noreferrer" />,
          img: ({ node: _n, ...p }) => <img {...p} src={file(p.src)} loading="lazy" />,
          input: ({ node, ...p }) => {
            if (p.type !== 'checkbox') return <input {...p} />
            const idx = Number((node?.properties as Record<string, unknown>)?.dataTaskIndex ?? -1)
            return (
              <input
                type="checkbox"
                checked={!!p.checked}
                disabled={!onToggleTask}
                onClick={(e) => e.stopPropagation()}
                onChange={() => onToggleTask?.(idx)}
                className={onToggleTask ? 'cursor-pointer' : undefined}
              />
            )
          },
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  )
})
