/**
 * Runs the eval cases against the real model (weather uses fixed data).
 *
 *   bun run evals                     every case once
 *   bun run evals --runs 3            each case 3×, to expose flaky behaviour
 *   bun run evals --filter weather    only cases whose name or group matches
 *   bun run evals --model claude-haiku-5-5   another model (default: the server's)
 *   bun run evals --runs 3 --save-baseline   accept these pass rates as the baseline
 *
 * Separate from `bun test`: it calls the real model, so it costs money
 * (about 12 cents a full Haiku run with --runs 3, 2 cents on Luna) and
 * results vary between runs.
 *
 * Models are random, so one slip in a few runs isn't news. Each case's pass
 * rate is compared with the model's baseline (evals/baselines/<model>.json,
 * committed); only a clear drop counts as a regression. Exits non-zero on a
 * regression, or, without a baseline, on any case that didn't pass every
 * run. "nice" checks (style) are reported as warnings and never fail.
 */
import { existsSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { modelProvider } from "../server/llm/models"
import { reasoningEffort as openaiEffort } from "../server/llm/openai/client"
import { defaultModel, isSelectableModel } from "../server/llm/provider"
import { cases } from "./cases"
import { runCase, type Case, type CaseRun, type TurnOutcome } from "./harness"

const argv = process.argv.slice(2)
const flag = (name: string) => {
  const i = argv.indexOf(`--${name}`)
  return i === -1 ? undefined : argv[i + 1]
}
const runs = Number(flag("runs") ?? 1)
const filter = flag("filter")?.toLowerCase()
const concurrency = Number(flag("concurrency") ?? 6)
const saveBaseline = argv.includes("--save-baseline")
const model = flag("model") ?? defaultModel
if (!model || !isSelectableModel(model)) {
  console.error(`Model "${model}" isn't priced in server/llm/models.ts, or its provider has no API key.`)
  process.exit(1)
}
const reasoningEffort = modelProvider(model) === "openai" ? openaiEffort : undefined

const selected = cases.filter((c) => !filter || `${c.group} ${c.name}`.toLowerCase().includes(filter))
if (selected.length === 0) {
  console.error(`No cases match "${filter}".`)
  process.exit(1)
}

// Every (case, run) pair, run with limited concurrency.
const jobs = selected.flatMap((testCase) => Array.from({ length: runs }, () => testCase))
const results = new Map<Case, CaseRun[]>(selected.map((c) => [c, []]))
const started = performance.now()
let done = 0

async function worker() {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const run = await runCase(job, { model })
    results.get(job)!.push(run)
    process.stdout.write(`\r  ${++done}/${selected.length * runs} runs`)
  }
}
console.log(`Running ${selected.length} case(s) × ${runs} run(s) on ${model}${reasoningEffort ? ` (effort: ${reasoningEffort})` : ""}…`)
await Promise.all(Array.from({ length: concurrency }, worker))
process.stdout.write("\r")

// ─── Baseline ───────────────────────────────────────────────────────────────

/** Pass rate per case name, from earlier runs the user accepted. */
type Baseline = { model: string; savedAt: string; cases: Record<string, { rate: number; runs: number }> }

const baselineFile = `evals/baselines/${model}.json`
const baseline: Baseline | null = existsSync(baselineFile) ? await Bun.file(baselineFile).json() : null

/**
 * A regression is a drop of more than one run in three: with 3 runs, one
 * slip from a case that's right ~95% of the time happens often by chance.
 */
const REGRESSION_MARGIN = 0.34

// ─── Report ─────────────────────────────────────────────────────────────────

/** What the model did in one turn, compactly: widgets with key args, then text. */
function summarizeTurn(turn: TurnOutcome) {
  const widgets = turn.widgets.map((w) => {
    const args = JSON.stringify(w.args ?? {})
    const result = w.result ? ` → ${w.result.status}` : ""
    return `${w.name.replace("show_", "")}${args.length > 60 ? `${args.slice(0, 57)}…}` : args}${result}`
  })
  const text = turn.text ? `"${turn.text.replace(/\s+/g, " ").slice(0, 70)}${turn.text.length > 70 ? "…" : ""}"` : ""
  return [...widgets, text].filter(Boolean).join(" + ") || "(nothing)"
}

const pad = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s.padEnd(n))
let totalCost = 0
let failedCases = 0
const regressions: string[] = []
let group = ""

for (const testCase of selected) {
  const caseRuns = results.get(testCase)!
  const passes = caseRuns.filter((r) => r.passed).length
  const cost = caseRuns.reduce((sum, r) => sum + r.costUsd, 0)
  totalCost += cost
  if (passes < caseRuns.length) failedCases++

  if (testCase.group !== group) {
    group = testCase.group
    console.log(`\n${group.toUpperCase()}`)
  }
  const mark = passes === caseRuns.length ? "✓" : passes === 0 ? "✗" : "~"
  const rate = runs > 1 ? ` ${passes}/${caseRuns.length}` : ""
  const before = baseline?.cases[testCase.name]
  const now = passes / caseRuns.length
  let versus = ""
  if (baseline && !before) versus = " (new)"
  else if (before && now < before.rate - REGRESSION_MARGIN) {
    versus = ` ↓ was ${Math.round(before.rate * 100)}%`
    regressions.push(testCase.name)
  } else if (before && now > before.rate + REGRESSION_MARGIN) versus = ` ↑ was ${Math.round(before.rate * 100)}%`
  // Show the last run: a failing one if there is one, so the report explains failures.
  const shown = caseRuns.find((r) => !r.passed) ?? caseRuns.at(-1)!
  console.log(`  ${mark}${rate} ${pad(testCase.name + versus, 48)} ${shown.turns.map(summarizeTurn).join("  ⟶  ")}`)
  for (const failure of [...new Set(caseRuns.flatMap((r) => r.failures))]) console.log(`      ↳ ${failure}`)
  for (const warning of [...new Set(caseRuns.flatMap((r) => r.warnings))]) console.log(`      ⚠ ${warning} (style, not failing)`)
}

const seconds = ((performance.now() - started) / 1000).toFixed(0)
console.log(
  `\n${selected.length - failedCases}/${selected.length} cases passed` +
    `${runs > 1 ? " every run" : ""} · $${totalCost.toFixed(4)} · ${seconds}s`
)

// Full results, for comparing runs.
await mkdir("evals/results", { recursive: true })
const file = `evals/results/${new Date().toISOString().replace(/[:.]/g, "-")}.json`
await Bun.write(
  file,
  JSON.stringify(
    {
      model,
      reasoningEffort: reasoningEffort ?? "default",
      cases: selected.map((c) => ({ group: c.group, name: c.name, runs: results.get(c) })),
    },
    null,
    2
  )
)
console.log(`Details: ${file}`)

if (saveBaseline) {
  // Merged, so a --filter run only updates the cases it ran.
  const cases = { ...baseline?.cases }
  for (const c of selected) {
    const caseRuns = results.get(c)!
    cases[c.name] = { rate: caseRuns.filter((r) => r.passed).length / caseRuns.length, runs: caseRuns.length }
  }
  await mkdir("evals/baselines", { recursive: true })
  await Bun.write(baselineFile, JSON.stringify({ model, savedAt: new Date().toISOString(), cases } satisfies Baseline, null, 2) + "\n")
  console.log(`Saved baseline: ${baselineFile}`)
} else if (baseline) {
  console.log(
    regressions.length > 0
      ? `Regressed vs baseline (${baseline.savedAt.slice(0, 10)}): ${regressions.join(", ")}`
      : `No regressions vs baseline (${baseline.savedAt.slice(0, 10)}).`
  )
} else {
  console.log(`No baseline for ${model}; save one with --save-baseline.`)
}

const failed = saveBaseline ? false : baseline ? regressions.length > 0 : failedCases > 0
process.exit(failed ? 1 : 0)
