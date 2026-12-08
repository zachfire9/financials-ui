// Session item ids are "session-item-N". Deleted numbers are never reused, so
// an imported file and a later Add account can't collide.

const sessionItemIDPattern = /^session-item-(\d+)$/

export function sessionItemID(sessionItemNumber: number) {
  return `session-item-${sessionItemNumber}`
}

export function highestSessionItemNumber(items: Array<{ id?: unknown }>) {
  return items.reduce((highest, item) => {
    const match = typeof item.id === 'string' ? sessionItemIDPattern.exec(item.id.trim()) : null
    return match ? Math.max(highest, Number(match[1])) : highest
  }, 0)
}

// Keeps the first occurrence of each id. A blank or repeated id gets the next
// session-item number above anything already in the list.
export function assignItemIds(items: Array<{ id?: unknown }>) {
  const seenIDs = new Set<string>()
  let lastSessionItemNumber = highestSessionItemNumber(items)
  return items.map((item) => {
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (id !== '' && !seenIDs.has(id)) {
      seenIDs.add(id)
      return id
    }
    lastSessionItemNumber += 1
    const freshID = sessionItemID(lastSessionItemNumber)
    seenIDs.add(freshID)
    return freshID
  })
}
