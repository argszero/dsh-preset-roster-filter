/**
 * Hide delegation-only agent presets from the roster a person chooses from,
 * while every one of them stays resolvable by id.
 *
 * Discussion #15234 reports the second of its two gaps: `AgentPresetRegistry`
 * registers every declared preset, and both human-facing lists read the whole
 * set — the new-session picker and the settings roster. A profile that declares
 * presets purely as subagent delegation targets therefore puts rows in front of
 * people who must never pick them: `dsh-tool-subagent` requires
 * `agentPreset: z.string().min(1)`, so a delegation preset has to stay
 * registered, but selecting one by hand composes a session that was never meant
 * for direct use. The reporter states there is no local workaround.
 *
 * The seam is the split between the two methods that serve that set.
 * `AgentPresetRegistry.list()` is the internal read (delegation, resolution,
 * default binding); `remoteExportList()` is the decorated wire method
 * (`@Remote('list')`) that produces `{ presets }` for the interface. Only the
 * second one decides what a person sees, so only the second one is wrapped:
 * delegation keeps resolving by id, `list()` keeps returning every declaration,
 * and `read`/`select`/`resolve` are never touched.
 *
 * The wrapper is an own property on the service instance, which is what the
 * gateway resolves per call: `prepareInvocation` looks the method up with
 * `Reflect.get(callReceiver, implementation)` on every request
 * (`packages/api/gateway/src/index.ts:842-843`), so the property written here is
 * the one a live interface calls — no restart, no core patch.
 *
 * Refusals are explicit rather than silent, because a roster that quietly lost
 * its rows is worse than one that shows a delegation preset: a preset that is
 * currently the default stays listed, a filter that would leave fewer rows than
 * `minVisible` restores rows in their original order, and a configured id that
 * matches no declaration is reported instead of hiding nothing in silence.
 *
 * @module @argszero/dsh-preset-roster-filter
 */

/** Cordis plugin name, as the loader reports it. */
export const name = 'preset-roster-filter'

/** The registry is the whole input: without it there is nothing to filter. */
export const inject = ['agentPresets']

/** Settings applied when the mounted row carries no config. */
export const DEFAULTS = Object.freeze({
  guard: 'hide',
  hidden: [],
  keepDefault: true,
  minVisible: 1,
  log: true,
})

/** Values the `guard` setting accepts. */
const GUARD_MODES = ['hide', 'observe', 'off']

/**
 * Brand carried by a wrapper this module installed.
 *
 * A disposer that finds another wrapper in the property it captured has to
 * delete the own property rather than restore that earlier one: on a nested
 * mount the earlier wrapper is a layer to unwind, not the state to return to,
 * and restoring it would put a dead layer back over the live method.
 */
const INSTALLED = Symbol.for('dsh-preset-roster-filter.installed')

/** Build a validation failure in the shape a Standard Schema reports. */
function fail(message) {
  return { issues: [{ message }] }
}

/** Validated settings, or the issues that prevented them. */
function validateSettings(value) {
  if (value === undefined || value === null) return { value: { ...DEFAULTS } }
  if (typeof value !== 'object' || Array.isArray(value)) return fail('config must be an object')
  const guard = value.guard ?? DEFAULTS.guard
  if (!GUARD_MODES.includes(guard)) return fail(`guard must be one of: ${GUARD_MODES.join(', ')}`)
  const hidden = value.hidden ?? DEFAULTS.hidden
  if (!Array.isArray(hidden)) return fail('hidden must be an array of preset ids')
  const ids = []
  for (const entry of hidden) {
    if (typeof entry !== 'string' || entry.trim() === '') return fail('each hidden entry must be a non-empty preset id')
    if (!ids.includes(entry.trim())) ids.push(entry.trim())
  }
  const keepDefault = value.keepDefault ?? DEFAULTS.keepDefault
  if (typeof keepDefault !== 'boolean') return fail('keepDefault must be a boolean')
  const minVisible = value.minVisible ?? DEFAULTS.minVisible
  if (!Number.isInteger(minVisible) || minVisible < 0) return fail('minVisible must be a non-negative integer')
  const log = value.log ?? DEFAULTS.log
  if (typeof log !== 'boolean') return fail('log must be a boolean')
  return { value: { guard, hidden: ids, keepDefault, minVisible, log } }
}

/** Plugin settings, validated by the loader through `Config['~standard']`. */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'dsh-preset-roster-filter',
    validate: validateSettings,
  },
}

/**
 * Fill absent settings with their defaults.
 * @param {unknown} config - the row's `config`, or nothing.
 * @returns validated settings; an invalid config falls back to the defaults with one warning.
 */
export function resolveSettings(config) {
  const result = validateSettings(config)
  if (result.value !== undefined) return result.value
  console.warn(`[preset-roster-filter] invalid config (${result.issues.map(issue => issue.message).join('; ')}); using defaults`)
  return { ...DEFAULTS }
}

/**
 * Resolve a Service view to the object that owns its properties.
 *
 * Cordis hands out a fresh view per read and keeps the seam on the instance, so
 * a wrapper written on the view would be forgotten by the next read.
 * @param {unknown} value - a service view, or already the instance.
 * @returns the instance when the view carries one, otherwise the value itself.
 */
export function instanceOf(value) {
  if (value === null || typeof value !== 'object') return value
  const original = value[Symbol.for('cordis.original')]
  return original !== null && typeof original === 'object' ? original : value
}

/**
 * Decide which roster rows a person may see.
 * @param {readonly object[]} presets - the rows the registry exported.
 * @param {object} settings - resolved settings.
 * @returns the rows to keep (original order), the ones dropped, and the ones a floor restored.
 */
export function selectRows(presets, settings) {
  const hidden = new Set(settings.hidden)
  const candidates = presets.filter(row => hidden.has(row.id))
  const dropped = new Set()
  for (const row of candidates) {
    if (settings.keepDefault && row.isDefault === true) continue
    dropped.add(row)
  }
  const restored = []
  let remaining = presets.length - dropped.size
  for (const row of candidates) {
    if (remaining >= settings.minVisible) break
    if (!dropped.has(row)) continue
    dropped.delete(row)
    restored.push(row)
    remaining += 1
  }
  return {
    kept: presets.filter(row => !dropped.has(row)),
    dropped: candidates.filter(row => dropped.has(row)),
    restored,
  }
}

/**
 * Build the wrapper for one mounted instance.
 * @param {object} settings - resolved settings.
 * @returns the wrapper factory and its counters, readable through {@link statsOf}.
 */
export function createFilter(settings) {
  const counters = { calls: 0, dropped: 0, restored: 0, last: null }

  /**
   * Wrap the wire method.
   * @param {Function} original - `remoteExportList` as it was found.
   * @returns the method a person's roster is produced by.
   */
  function wrap(original) {
    const wrapped = async function remoteExportList(...args) {
      const roster = await original.apply(this, args)
      counters.calls += 1
      if (roster === null || typeof roster !== 'object' || !Array.isArray(roster.presets)) return roster
      const { kept, dropped, restored } = selectRows(roster.presets, settings)
      // The decision, not the outcome: `returned` is what this call handed back,
      // which differs from `visible` exactly when observe mode was asked to
      // count without changing anything.
      counters.last = { visible: kept.length, dropped: dropped.length, restored: restored.length, returned: roster.presets.length }
      if (settings.guard === 'observe') return roster
      if (dropped.length === 0 && restored.length === 0) return roster
      counters.dropped += dropped.length
      counters.restored += restored.length
      if (settings.log && dropped.length > 0) {
        console.warn(`[preset-roster-filter] hid ${dropped.length} preset(s) from the roster: ${dropped.map(row => row.id).join(', ')}`)
      }
      if (settings.log && restored.length > 0) {
        console.warn(`[preset-roster-filter] kept ${restored.map(row => row.id).join(', ')} visible: minVisible would not be met`)
      }
      return { ...roster, presets: kept }
    }
    Object.defineProperty(wrapped, INSTALLED, { value: true })
    wrapped.counters = counters
    return wrapped
  }

  return { wrap, counters }
}

/**
 * Read one wrapper's counters.
 * @param {unknown} method - the wrapper, or anything else.
 * @returns the counters, or undefined when the value is not a wrapper this module built.
 */
export function statsOf(method) {
  const counters = method?.counters
  return counters !== undefined && typeof counters.calls === 'number' ? counters : undefined
}

/**
 * Cordis entry point.
 * @param {object} ctx - the plugin context; `agentPresets` must be available.
 * @param {unknown} config - the row's `config`.
 * @returns a disposer that puts the service back exactly as it was found.
 */
export function apply(ctx, config) {
  const settings = resolveSettings(config)
  if (settings.guard === 'off') return undefined
  const service = ctx.agentPresets
  if (service === undefined || service === null) {
    console.warn('[preset-roster-filter] agentPresets is unavailable; nothing was filtered')
    return undefined
  }
  const registry = instanceOf(service)
  const before = Object.getOwnPropertyDescriptor(registry, 'remoteExportList')
  const original = typeof registry.remoteExportList === 'function' ? registry.remoteExportList : undefined
  if (original === undefined) {
    console.warn('[preset-roster-filter] this registry has no remoteExportList; nothing was filtered')
    return undefined
  }
  const { wrap, counters } = createFilter(settings)
  const wrapped = wrap(original)
  Object.defineProperty(registry, 'remoteExportList', {
    value: wrapped,
    configurable: true,
    writable: true,
    enumerable: false,
  })

  if (settings.hidden.length > 0 && typeof registry.list === 'function') {
    Promise.resolve()
      .then(() => registry.list())
      .then((rows) => {
        if (!Array.isArray(rows)) return
        const known = new Set(rows.map(row => row.id))
        const unknown = settings.hidden.filter(id => !known.has(id))
        if (unknown.length > 0 && settings.log) {
          console.warn(`[preset-roster-filter] no declared preset matches: ${unknown.join(', ')}`)
        }
        void counters
      })
      .catch(() => {})
  }

  return () => {
    const current = Object.getOwnPropertyDescriptor(registry, 'remoteExportList')
    if (current === undefined || current.value !== wrapped) return
    if (before === undefined || before.value?.[INSTALLED] === true) delete registry.remoteExportList
    else Object.defineProperty(registry, 'remoteExportList', before)
  }
}
