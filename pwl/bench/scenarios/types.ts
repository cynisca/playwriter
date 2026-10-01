// Scenario types for multi-step task benchmarking.
//
// A scenario defines a task (e.g. "log into the form, verify success") and
// expresses it two ways: the `current` flow (raw `pwl -e` with explicit
// snapshots between actions, the pre-primitives style) and the `primitives`
// flow (`pwl click`/`fill`/`goto` + minimal snapshots).
//
// The runner executes both flows, captures stdout+stderr of each step, and
// totals the tokens consumed (input args + output combined). The delta is
// the tokens an agent would save by driving via primitives vs raw -e.

export interface ScenarioStep {
  description: string
  command: string[] // argv after the binary; first element is the subcommand or flag
}

export interface Scenario {
  id: string
  fixtureUrl: string
  description: string
  expectedFinalOutput: string
  current: ScenarioStep[]
  primitives: ScenarioStep[]
}
