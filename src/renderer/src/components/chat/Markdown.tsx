// Replies as Markdown. Adapted from Claude Session Dashboard's Markdown view
// (MIT, Copyright (c) 2026 Beau Lewis): react-markdown with GitHub-flavored
// Markdown and no raw HTML (react-markdown never renders HTML from the text),
// images in the text are never loaded (no network), and links open in your
// browser only if the app allows them (the main process checks each one). A
// link react-markdown blanked (a scheme it won't keep, such as sandbox:) says
// so too, as a refused one does (1.7.2).

import { memo } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { toast } from 'sonner'
import { api, errorMessage } from '@/lib/api'

/** What the main process says when it refuses a link (shell:openExternal). */
const NOT_OPENED = 'Only the providers’ own pages open from here.'

const components: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault()
        if (!href) {
          toast.error('Link not opened', { description: NOT_OPENED })
          return
        }
        api
          .openExternal(href)
          .catch((err: unknown) =>
            toast.error('Link not opened', { description: errorMessage(err) })
          )
      }}
      className="text-primary underline underline-offset-2"
    >
      {children}
    </a>
  ),
  // Images in a reply's text are never fetched.
  img: ({ alt }) => <span className="text-muted-foreground">[image{alt ? `: ${alt}` : ''}]</span>,
  pre: ({ children }) => (
    <pre className="selectable my-2 overflow-x-auto rounded-lg border border-border bg-secondary px-3 py-2.5 font-mono text-[12px] leading-[1.6]">
      {children}
    </pre>
  ),
  code: ({ children, className }) => (
    <code className={className ?? 'rounded bg-secondary px-1 py-0.5 font-mono text-[12.5px]'}>
      {children}
    </code>
  ),
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="text-[13px]">{children}</table>
    </div>
  )
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose-chat selectable text-[14px] leading-[1.65] [&_li]:my-0.5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_td]:border [&_td]:border-border [&_td]:px-2 [&_th]:border [&_th]:border-border [&_th]:px-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&_h1]:mt-3 [&_h1]:text-[17px] [&_h1]:font-semibold [&_h2]:mt-3 [&_h2]:text-[16px] [&_h2]:font-semibold [&_h3]:mt-2 [&_h3]:font-semibold [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} skipHtml>
        {text}
      </ReactMarkdown>
    </div>
  )
})
