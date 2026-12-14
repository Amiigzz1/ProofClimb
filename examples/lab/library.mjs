// Pure, resettable candidate. A reminder belongs to the current desk. A receipt belongs to its issuer.
export default function library() {
  let desk = 'west'
  let issuer = null
  const events = []
  return action => {
    if (action === 'lend') issuer = desk
    if (action === 'move') desk = desk === 'west' ? 'east' : 'west'
    if (action === 'return') issuer = null
    if (action === 'notify' && issuer) events.push(desk)
    return { desk, receipt: issuer, reminders: [...events] }
  }
}
