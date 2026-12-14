// The only business rule that changes is whether authors can publish their own drafts.
function policy(authorCanPublish) {
  return (actor, page, action) => {
    if (actor.site !== page.site || page.state !== 'draft') return false
    if (action !== 'edit' && action !== 'publish') return false
    if (actor.role === 'editor') return true
    if (actor.role !== 'author' || actor.id !== page.owner) return false
    return action === 'edit' || authorCanPublish
  }
}

function site(can, display = can) {
  return {
    can,
    controls(actor, page) {
      return ['edit', 'publish'].filter(action => display(actor, page, action))
    },
    apply(actor, page, action, title) {
      if (!can(actor, page, action)) return false
      if (action === 'publish') page.state = 'published'
      if (action === 'edit') page.title = title
      page.revision++
      return true
    },
  }
}

const original = policy(true)
const revised = policy(false)

export const variants = {
  baseline: site(original),
  'ui-only': site(original, revised),
  candidate: site(revised),
}
