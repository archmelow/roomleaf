// Takes back what Claude wrote between two moments and keeps everybody else's edits.
import text from './ot-text.js'

const isClaude = record => record.uid === 'claude'

// The edit that turns the present text into what it would be without Claude's
// edits: walk through the history, collecting their opposites and carrying
// those along over all that others typed since.
export function opposite(records, from, to = Infinity) {
  let op = []
  for (const record of records) {
    if (isClaude(record) && record.t >= from && record.t <= to) op = text.compose(text.invert(record.op), op)
    else op = text.transform(op, record.op, 'left')
  }
  return op
}

export async function undoFlight(store, { from, to }) {
  const tree = await store.getTree()
  await Promise.all(Object.keys(tree).filter(id => tree[id].type === 'doc').map(async id => {
    const session = store.doc(id)
    await session.ready
    const history = await session.opsSince(0)
    if (!history) throw new Error(`${tree[id].name}: history is incomplete`)
    const { version } = session
    const op = opposite(history.map(([, record]) => record), from, to)
    if (op.length) await session.commit({ op, v: version, src: `undo.${Date.now()}`, uid: 'undo' })
  }))
}
