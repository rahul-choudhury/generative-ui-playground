import type { Message, StreamEvent, ToolResult } from "../../shared/protocol"
import { definitions, getDefinition } from "../../widgets/definitions"
import { validateWidget } from "../../widgets/validate"
import { hasResolver, resolveWidget } from "../widgets/resolvers"
import { widgetOutput } from "./history"
import { defaultModel, providerFor, type ToolCall } from "./provider"

/**
 * One reply, as our own StreamEvents, from the provider that serves the
 * model (see provider.ts). Provider-neutral: the provider streams each model
 * request; this decides what to offer it and whether to ask again.
 *
 * Usually one model request per turn: a widget call ends the reply. Data
 * widgets (those with a server resolver, e.g. weather) get a second pass:
 * the model only named a place, so once the server has fetched the facts
 * they're sent back to it and it continues, answering from real data.
 */
/** Where data widgets get their data. Swappable so evals can use fixed data. */
export type DataSource = {
  hasResolver: (name: string) => boolean
  resolveWidget: (name: string, args: unknown, signal: AbortSignal) => Promise<ToolResult>
}

const liveData: DataSource = { hasResolver, resolveWidget }

export type StreamOptions = {
  /** Where data widgets get their data (evals pass fixed data). */
  data?: DataSource
  /** Which model to use; must already be validated. Defaults to the server's. */
  model?: string
}

export async function* streamChat(
  messages: Message[],
  signal: AbortSignal,
  { data = liveData, model = defaultModel! }: StreamOptions = {}
): AsyncGenerator<StreamEvent> {
  try {
    const turn = providerFor(model).startTurn(messages)

    // Rules enforced by which tools are offered, not just asked for in
    // descriptions (evals showed the model breaking them occasionally):
    // - right after the user answered a choice, no second choice in a row
    // - the second pass can't start another fetch after a successful one
    //   (GPT-6 Luna refetched instead of answering). After a failed one it
    //   still can: without the tool, Sonnet told users it had none. A call
    //   made there is shown, but never gets a third pass.
    const justAnsweredChoice = messages
      .findLast((m) => m.role === "assistant")
      ?.parts.some((p) => p.type === "widget" && p.name === "show_choices")
    let fetchFailed = false
    const excluded = (name: string, pass: number) =>
      (justAnsweredChoice && name === "show_choices") || (pass === 2 && !fetchFailed && data.hasResolver(name))

    for (let pass = 1; pass <= 2; pass++) {
      const tools = definitions.filter((widget) => !excluded(widget.name, pass))
      const calls: ToolCall[] = []
      // Data being fetched, keyed by call id. Started as soon as args end,
      // overlapping with the rest of the stream.
      const fetches = new Map<string, Promise<ToolResult>>()
      const onToolCall = (call: ToolCall) => {
        logIfUnrenderable(call.name, call.args)
        calls.push(call)
        if (data.hasResolver(call.name)) fetches.set(call.id, data.resolveWidget(call.name, call.args, signal))
      }
      const outcome = yield* turn.pass({ model, tools, signal, onToolCall })
      if (outcome === "stopped") return // error already reported

      // Wait for any data still being fetched, and send it to the client.
      const results = new Map<string, ToolResult>()
      for (const [id, pending] of fetches) {
        const result = await pending
        results.set(id, result)
        if (result.status === "error") fetchFailed = true
        yield { type: "tool-result", id, result }
      }
      // A second pass only happens when there's fetched data the model should
      // answer from (a checklist needs none; neither does a display-only
      // photo, whose widget sets continueAfter: false).
      const needsAnswer = calls.some(
        (call) => fetches.has(call.id) && getDefinition(call.name)?.result?.continueAfter !== false
      )
      if (!needsAnswer || pass === 2) break

      // Second pass: an output for every call. Data widgets get their facts;
      // others the same text history would give them, so later turns read
      // identically.
      turn.addToolOutputs(
        calls.map((call) => ({
          id: call.id,
          output: widgetOutput({ type: "widget", ...call, result: results.get(call.id) }),
        }))
      )
    }

    yield { type: "done" }
  } catch (err) {
    if (signal.aborted) return // the client hit Stop; nobody is listening
    console.error(err)
    yield { type: "error", message: err instanceof Error ? err.message : "Unknown error" }
  }
}

/**
 * The client shows a fallback for these; logging here puts the reason in the
 * server terminal too, not just the browser console. Args still go to the
 * client unchanged: it renders the fallback (with details) itself.
 */
function logIfUnrenderable(name: string, args: unknown) {
  const result = validateWidget(name, args)
  if (result.status === "unknown") console.warn(`[widget] unknown widget "${name}"`)
  if (result.status === "invalid") {
    console.warn(`[widget] invalid ${name} arguments:\n  ${result.issues.join("\n  ")}`)
  }
}
