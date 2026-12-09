/** Values the `guard` setting accepts. */
export type GuardMode = 'hide' | 'observe' | 'off'

/** One row of the roster the registry exports to the interface. */
export interface RosterRow {
  readonly id: string
  readonly name?: string
  readonly description?: string
  readonly order?: number
  readonly broken?: string
  readonly isDefault?: boolean
}

/** Resolved plugin settings. */
export interface Settings {
  /** `hide` filters the roster, `observe` only counts, `off` mounts nothing. */
  readonly guard: GuardMode
  /** Preset ids a person must not see. */
  readonly hidden: readonly string[]
  /** Keep a hidden preset listed while it is the current default. */
  readonly keepDefault: boolean
  /** Rows the roster never falls below; rows are restored in their original order. */
  readonly minVisible: number
  /** Whether each correction is reported on the console. */
  readonly log: boolean
}

/** What one roster read did. */
export interface Selection {
  readonly kept: readonly RosterRow[]
  readonly dropped: readonly RosterRow[]
  readonly restored: readonly RosterRow[]
}

/** Running counts of one mounted filter. */
export interface Counters {
  readonly calls: number
  readonly dropped: number
  readonly restored: number
  readonly last: {
    /** Rows the decision left visible. */
    readonly visible: number
    /** Rows the decision dropped. */
    readonly dropped: number
    /** Rows `minVisible` put back. */
    readonly restored: number
    /** Rows this call actually returned; differs from `visible` only under `observe`. */
    readonly returned: number
  } | null
}

/** The wrapper this module builds, as far as a caller may look at it. */
export interface RosterFilterMethod {
  (...args: unknown[]): Promise<unknown>
  readonly counters: Counters
}

/** Plugin name mounted by the Cordis loader. */
export declare const name: 'preset-roster-filter'

/** The registry is required: without it there is no roster to filter. */
export declare const inject: readonly string[]

/** Settings applied when the mounted row carries no config. */
export declare const DEFAULTS: Readonly<Settings>

/** Plugin settings, validated by the loader through `Config['~standard']`. */
export declare const Config: {
  '~standard': {
    readonly version: 1
    readonly vendor: 'dsh-preset-roster-filter'
    validate(value: unknown): { value: Settings } | { issues: { message: string }[] }
  }
}

/** Fill absent settings with their defaults; an invalid config falls back with one warning. */
export declare function resolveSettings(config?: unknown): Settings

/** Resolve a Service view to the object that owns its properties. */
export declare function instanceOf<T>(value: T): T

/** Decide which roster rows a person may see, preserving original order. */
export declare function selectRows(presets: readonly RosterRow[], settings: Settings): Selection

/** Build the wrapper for one mounted instance. */
export declare function createFilter(settings: Settings): {
  wrap(original: (...args: unknown[]) => Promise<unknown>): RosterFilterMethod
  counters: Counters
}

/** Read one wrapper's counters, or undefined when the value is not one of this module's wrappers. */
export declare function statsOf(method: unknown): Counters | undefined

/** Cordis entry point; returns a disposer that restores the service exactly. */
export declare function apply(ctx: { agentPresets?: unknown }, config?: unknown): (() => void) | undefined
