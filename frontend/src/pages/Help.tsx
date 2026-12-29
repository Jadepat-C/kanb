/** /help: a short tour of Kanb (docs/help.en.md and docs/help.th.md), in the language the person uses. */
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { Markdown } from '../components/Markdown'
import en from '../../../docs/help.en.md?raw'
import th from '../../../docs/help.th.md?raw'

export function Help() {
  const { i18n } = useTranslation()
  const nav = useNavigate()
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl p-4 sm:p-6">
        <article
          className="rounded-xl border border-line bg-surface p-5 sm:p-8 [&_table]:block [&_table]:overflow-x-auto"
          onClick={(e) => {
            // links inside the app (like the API reference) stay in the app
            const a = (e.target as HTMLElement).closest('a')
            const href = a?.getAttribute('href')
            if (a && href?.startsWith('/')) {
              e.preventDefault()
              nav(href)
            }
          }}
        >
          <Markdown source={i18n.language === 'th' ? th : en} />
        </article>
      </div>
    </div>
  )
}
