// Synthetic service. Its caller supplies the cache and background queue.
export function transfer(record, desk, cache, queue) {
  if (!record.active || record.desk_id === desk) return false
  record.desk_id = desk
  cache.evict(record)
  queue.enqueue(record)
  return true
}
