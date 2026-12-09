# @argszero/dsh-preset-roster-filter

Hide delegation-only agent presets from the roster a person chooses from, while keeping every one of them resolvable by id.

Answers gap 2 of [discussion #15234](https://github.com/deepseek-ai/deepseek-harness/discussions/15234).

## The gap

`AgentPresetRegistry` registers every declared preset, and both human-facing lists read the whole set: the new-session picker and the settings roster. A profile that declares presets purely as subagent delegation targets therefore puts rows in front of people who must never pick them.

Delegation presets have to stay registered — `dsh-tool-subagent` requires `agentPreset: z.string().min(1)` — but nothing stops a person selecting one by hand, which composes a session that was never meant for direct use.

## What this does

It wraps **one method**, not the registry:

| method | who reads it | touched |
|---|---|---|
| `remoteExportList()` — the `@Remote('list')` wire method | the interface, through `remote.agentPresets.list()` | **wrapped** |
| `list()` | delegation, resolution, default binding | untouched |
| `resolve(id)` / `read(id)` / `select(agent, id)` | binding a preset to a session | untouched |

So a hidden preset disappears from the picker and the roster, and stays fully usable as a delegation target and as the current default.

The wrapper is an own property on the service instance, which is what the gateway resolves per call — `prepareInvocation` looks the method up with `Reflect.get(callReceiver, implementation)` on every request (`packages/api/gateway/src/index.ts:842-843`). No core patch, no restart, no fork.

## Install

```sh
dsh plugin add @argszero/dsh-preset-roster-filter
```

## Configure

In the profile's `cordis.patch.yml`:

```yaml
- id: preset-roster-filter
  name: '@argszero/dsh-preset-roster-filter'
  config:
    hidden:
      - worker
      - reviewer
```

```yaml
config:
  hidden: [worker, reviewer]   # preset ids a person must not see
  guard: hide                  # hide | observe | off
  keepDefault: true            # a hidden preset stays listed while it is the default
  minVisible: 1                # the roster never falls below this many rows
  log: true                    # report each correction on the console
```

`observe` keeps the roster as it is and only counts what would have been hidden, which is how you check a list before you trust it. `off` mounts nothing.

## Refusals are explicit

A roster that quietly lost its rows is worse than one showing a delegation preset, so three cases are handled rather than ignored:

- **The current default is never hidden** while `keepDefault` is set — otherwise the picker cannot show which preset a new session will use.
- **`minVisible` is a floor.** A filter that would leave fewer rows restores them in their original order, and says which ones it kept and why.
- **An unknown id is reported.** A typo in `hidden` would otherwise hide nothing in silence.

## Test

```sh
npm test
```

The suite drives the registry shape directly — `remoteExportList`, `list`, `resolve`, and the disposer — with no harness and no network.
