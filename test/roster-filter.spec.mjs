import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  apply,
  Config,
  createFilter,
  DEFAULTS,
  instanceOf,
  name,
  resolveSettings,
  selectRows,
  statsOf,
} from '../lib/index.js'

/**
 * Behaviour under test: one method of the preset registry is wrapped — the
 * `@Remote('list')` wire method the interface reads — so a delegation-only
 * preset disappears from the roster a person chooses from while every other
 * read of the registry still sees it.
 *
 * The registry is faked as the shape the harness has: `remoteExportList` on the
 * prototype, `list`/`resolve` beside it, `{ presets }` on the wire.
 */

/** Silence one console method for the duration of `run`, returning what it printed. */
async function captureWarnings(run) {
  const lines = []
  const original = console.warn
  console.warn = (...args) => { lines.push(args.join(' ')) }
  try {
    await run()
  } finally {
    console.warn = original
  }
  return lines
}

/** Rows as a registry would hold them. */
const ROWS = [
  { id: 'standard', name: 'Standard', order: 1 },
  { id: 'worker', name: 'Worker', order: 2 },
  { id: 'reviewer', name: 'Reviewer', order: 3 },
]

/** The registry shape the harness ships: two reads, one wire export. */
class FakeRegistry {
  constructor(rows = ROWS, defaultId = 'standard') {
    this.rows = rows
    this.defaultId = defaultId
  }

  async list() {
    return this.rows
  }

  async remoteExportList() {
    return { presets: this.rows.map(row => ({ ...row, isDefault: row.id === this.defaultId })) }
  }

  async resolve(id) {
    const row = this.rows.find(candidate => candidate.id === id)
    if (row === undefined) throw new Error(`Unknown agent preset: ${id}`)
    return row
  }
}

/** Mount the plugin over a fresh registry. */
function mount(config, rows, defaultId) {
  const registry = new FakeRegistry(rows, defaultId)
  const dispose = apply({ agentPresets: registry }, config)
  return { registry, dispose }
}

test('the package declares the service it needs and a validated config', () => {
  assert.equal(name, 'preset-roster-filter')
  assert.deepEqual(DEFAULTS, { guard: 'hide', hidden: [], keepDefault: true, minVisible: 1, log: true })
  const ok = Config['~standard'].validate({ hidden: ['worker'] })
  assert.deepEqual(ok.value.hidden, ['worker'])
  const bad = Config['~standard'].validate({ guard: 'hide-all' })
  assert.equal(bad.value, undefined)
  assert.match(bad.issues[0].message, /guard must be one of/)
})

test('a configured preset leaves the roster a person reads', async () => {
  const { registry, dispose } = mount({ hidden: ['worker'] })
  const roster = await registry.remoteExportList()
  assert.deepEqual(roster.presets.map(row => row.id), ['standard', 'reviewer'])
  dispose()
})

test('surviving rows keep their order and their identity', async () => {
  const { registry, dispose } = mount({ hidden: ['worker'] })
  const roster = await registry.remoteExportList()
  assert.deepEqual(roster.presets.map(row => row.order), [1, 3])
  assert.equal(roster.presets[0].isDefault, true)
  dispose()
})

test('delegation still reads every declaration through list()', async () => {
  const { registry, dispose } = mount({ hidden: ['worker', 'reviewer'] })
  const rows = await registry.list()
  assert.deepEqual(rows.map(row => row.id), ['standard', 'worker', 'reviewer'])
  dispose()
})

test('a hidden preset still resolves by id', async () => {
  const { registry, dispose } = mount({ hidden: ['worker'] })
  const row = await registry.resolve('worker')
  assert.equal(row.id, 'worker')
  dispose()
})

test('the current default stays visible while keepDefault is set', async () => {
  const { registry, dispose } = mount({ hidden: ['standard'] }, ROWS, 'standard')
  const roster = await registry.remoteExportList()
  assert.deepEqual(roster.presets.map(row => row.id), ['standard', 'worker', 'reviewer'])
  dispose()
})

test('keepDefault false hides the default too', async () => {
  const { registry, dispose } = mount({ hidden: ['standard'], keepDefault: false, minVisible: 0 }, ROWS, 'standard')
  const roster = await registry.remoteExportList()
  assert.deepEqual(roster.presets.map(row => row.id), ['worker', 'reviewer'])
  dispose()
})

test('minVisible restores rows in their original order and says why', async () => {
  const rows = [{ id: 'alpha', order: 1 }, { id: 'beta', order: 2 }]
  let roster
  const lines = await captureWarnings(async () => {
    const { registry, dispose } = mount({ hidden: ['alpha', 'beta'], keepDefault: false, minVisible: 1 }, rows, 'alpha')
    roster = await registry.remoteExportList()
    dispose()
  })
  assert.deepEqual(roster.presets.map(row => row.id), ['alpha'])
  assert.ok(lines.some(line => /kept alpha visible/.test(line)))
})

test('minVisible zero allows an empty roster', async () => {
  const { registry, dispose } = mount({ hidden: ['standard', 'worker', 'reviewer'], keepDefault: false, minVisible: 0 })
  const roster = await registry.remoteExportList()
  assert.deepEqual(roster.presets, [])
  dispose()
})

test('observe counts what would be hidden and changes nothing', async () => {
  const { registry, dispose } = mount({ hidden: ['worker'], guard: 'observe' })
  const roster = await registry.remoteExportList()
  assert.deepEqual(roster.presets.map(row => row.id), ['standard', 'worker', 'reviewer'])
  assert.deepEqual(statsOf(registry.remoteExportList).last, { visible: 2, dropped: 1, restored: 0, returned: 3 })
  assert.equal(statsOf(registry.remoteExportList).dropped, 0)
  dispose()
})

test('off leaves the method exactly as it was found', async () => {
  const registry = new FakeRegistry()
  const before = registry.remoteExportList
  const dispose = apply({ agentPresets: registry }, { hidden: ['worker'], guard: 'off' })
  assert.equal(dispose, undefined)
  assert.equal(registry.remoteExportList, before)
  assert.equal(Object.getOwnPropertyDescriptor(registry, 'remoteExportList'), undefined)
})

test('dispose removes the own property when the method came from the prototype', async () => {
  const { registry, dispose } = mount({ hidden: ['worker'] })
  assert.notEqual(registry.remoteExportList, FakeRegistry.prototype.remoteExportList)
  dispose()
  assert.equal(Object.getOwnPropertyDescriptor(registry, 'remoteExportList'), undefined)
  const roster = await registry.remoteExportList()
  assert.deepEqual(roster.presets.map(row => row.id), ['standard', 'worker', 'reviewer'])
})

test('dispose restores a pre-existing own property exactly', async () => {
  const registry = new FakeRegistry()
  const own = Object.getOwnPropertyDescriptor(registry, 'remoteExportList')
  assert.equal(own, undefined)
  const pinned = async () => ({ presets: [] })
  Object.defineProperty(registry, 'remoteExportList', { value: pinned, configurable: true, writable: false, enumerable: true })
  const before = Object.getOwnPropertyDescriptor(registry, 'remoteExportList')
  const dispose = apply({ agentPresets: registry }, { hidden: ['worker'], minVisible: 0 })
  assert.notEqual(registry.remoteExportList, pinned)
  dispose()
  assert.deepEqual(Object.getOwnPropertyDescriptor(registry, 'remoteExportList'), before)
})

test('a stale disposer does not clobber a newer mount', async () => {
  const registry = new FakeRegistry()
  const first = apply({ agentPresets: registry }, { hidden: ['worker'] })
  const wrappedByFirst = registry.remoteExportList
  const second = apply({ agentPresets: registry }, { hidden: ['reviewer'] })
  const wrappedBySecond = registry.remoteExportList
  assert.notEqual(wrappedByFirst, wrappedBySecond)
  first()
  assert.equal(registry.remoteExportList, wrappedBySecond)
  second()
  assert.equal(Object.getOwnPropertyDescriptor(registry, 'remoteExportList'), undefined)
})

test('a configured id that matches nothing is reported', async () => {
  let dispose
  const lines = await captureWarnings(async () => {
    const mounted = mount({ hidden: ['wroker'] })
    dispose = mounted.dispose
    await new Promise(resolve => setImmediate(resolve))
  })
  assert.ok(lines.some(line => /no declared preset matches: wroker/.test(line)))
  dispose()
})

test('an invalid config falls back to the defaults instead of throwing', async () => {
  let settings
  const lines = await captureWarnings(async () => { settings = resolveSettings({ hidden: 'worker' }) })
  assert.deepEqual(settings, DEFAULTS)
  assert.ok(lines.some(line => /invalid config/.test(line)))
})

test('a roster that is not { presets } passes through untouched', async () => {
  const registry = new FakeRegistry()
  Object.defineProperty(registry, 'remoteExportList', {
    configurable: true,
    writable: true,
    value: async () => ({ presets: 'not-an-array' }),
  })
  const dispose = apply({ agentPresets: registry }, { hidden: ['worker'] })
  assert.deepEqual(await registry.remoteExportList(), { presets: 'not-an-array' })
  dispose()
})

test('counters record what the roster read did', async () => {
  const { registry, dispose } = mount({ hidden: ['worker'] })
  await registry.remoteExportList()
  await registry.remoteExportList()
  const counters = statsOf(registry.remoteExportList)
  assert.equal(counters.calls, 2)
  assert.equal(counters.dropped, 2)
  assert.equal(counters.restored, 0)
  assert.deepEqual(counters.last, { visible: 2, dropped: 1, restored: 0, returned: 3 })
  dispose()
})

test('statsOf declines anything it did not build', () => {
  assert.equal(statsOf(async () => ({})), undefined)
  assert.equal(statsOf(undefined), undefined)
  const { wrap } = createFilter({ ...DEFAULTS, hidden: ['worker'] })
  assert.deepEqual(statsOf(wrap(async () => ({ presets: [] }))).calls, 0)
})

test('instanceOf unwraps a cordis view to the instance that owns it', async () => {
  const instance = new FakeRegistry()
  const view = { [Symbol.for('cordis.original')]: instance }
  assert.equal(instanceOf(view), instance)
  assert.equal(instanceOf(instance), instance)
  assert.equal(instanceOf(null), null)
  assert.equal(instanceOf(7), 7)
})

test('mounting through a view filters the instance behind it', async () => {
  const instance = new FakeRegistry()
  const view = { [Symbol.for('cordis.original')]: instance }
  const dispose = apply({ agentPresets: view }, { hidden: ['worker'] })
  assert.equal(Object.getOwnPropertyDescriptor(instance, 'remoteExportList')?.value, instance.remoteExportList)
  const roster = await instance.remoteExportList()
  assert.deepEqual(roster.presets.map(row => row.id), ['standard', 'reviewer'])
  dispose()
  assert.equal(Object.getOwnPropertyDescriptor(instance, 'remoteExportList'), undefined)
})

test('hidden entries are trimmed and de-duplicated', () => {
  const { value } = Config['~standard'].validate({ hidden: [' worker ', 'worker', 'reviewer'] })
  assert.deepEqual(value.hidden, ['worker', 'reviewer'])
})

test('a profile without the registry warns and mounts nothing', async () => {
  let dispose
  const lines = await captureWarnings(async () => { dispose = apply({}, { hidden: ['worker'] }) })
  assert.equal(dispose, undefined)
  assert.ok(lines.some(line => /agentPresets is unavailable/.test(line)))
})

test('a registry without the wire method warns and mounts nothing', async () => {
  let dispose
  const lines = await captureWarnings(async () => {
    dispose = apply({ agentPresets: { list: async () => [] } }, { hidden: ['worker'] })
  })
  assert.equal(dispose, undefined)
  assert.ok(lines.some(line => /no remoteExportList/.test(line)))
})

test('selectRows is pure over the rows it is given', () => {
  const rows = ROWS.map(row => ({ ...row, isDefault: row.id === 'standard' }))
  const frozen = rows.map(row => ({ ...row }))
  const selection = selectRows(rows, { ...DEFAULTS, hidden: ['worker'] })
  assert.deepEqual(rows, frozen)
  assert.deepEqual(selection.dropped.map(row => row.id), ['worker'])
  assert.equal(selection.restored.length, 0)
})
