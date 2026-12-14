import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'
import { variants } from './site.mjs'

const draft = { site: 'north', owner: 1, title: 'News', state: 'draft', revision: 2 }
const author = { site: 'north', id: 1, role: 'author' }
const editor = { site: 'north', id: 2, role: 'editor' }
const viewer = { site: 'north', id: 3, role: 'viewer' }
const edited = { ...draft, title: 'Update', revision: 3 }
const published = { ...draft, state: 'published', revision: 3 }

export function evaluate(variant) {
  if (!Object.hasOwn(variants, variant)) throw new Error('Expected baseline, ui-only or candidate')
  const site = variants[variant]

  // Each case gets a fresh draft. Denial must leave every field unchanged.
  function check(actor, action, expected = null) {
    const page = { ...draft }
    const allowed = expected !== null
    const control = site.controls(actor, page).includes(action) === allowed
    const model = site.can(actor, page, action) === allowed
    const result = site.apply(actor, page, action, 'Update')
    const decision = model && result === allowed && isDeepStrictEqual(page, expected ?? draft)
    return { control, decision, both: control && decision }
  }

  const publish = check(author, 'publish')
  const otherAuthor = { ...author, id: 4 }
  const otherPublish = check(otherAuthor, 'publish')
  const otherSite = { ...editor, site: 'south' }
  return {
    'publish-control': publish.control && otherPublish.control,
    'publish-decision': publish.decision && otherPublish.decision,
    'editor-publish': check(editor, 'publish', published).both,
    'site-scope': check(otherSite, 'publish').both && check(otherSite, 'edit').both,
    'draft-edit': check(author, 'edit', edited).both && check(editor, 'edit', edited).both
      && check(otherAuthor, 'edit').both,
    'viewer-readonly': check(viewer, 'publish').both && check(viewer, 'edit').both,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checks = evaluate(process.argv[2])
  console.log(JSON.stringify(checks, null, 2))
  if (!Object.values(checks).every(Boolean)) process.exitCode = 1
}
