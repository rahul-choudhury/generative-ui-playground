import { Hono } from "hono"
import { stream } from "hono/streaming"
import { ChatRequestSchema, type ModelsResponse } from "../shared/protocol"
import { configurationProblems, defaultModel, isSelectableModel, selectableModels } from "./llm/provider"
import { streamChat } from "./llm/stream"

// Fail at startup, with the fix in the message, rather than on every
// message (see configurationProblems).
const problems = configurationProblems()
if (problems.length > 0) throw new Error(problems.join("\n"))

const app = new Hono()

/** What the model selector offers: priced models, and the server default. */
app.get("/api/models", (c) => c.json({ models: selectableModels, default: defaultModel! } satisfies ModelsResponse))

app.post("/api/chat", async (c) => {
  const parsed = ChatRequestSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json({ error: "Invalid request body", issues: parsed.error.issues }, 400)
  }

  // The client may only pick from the list above: a model name from the
  // browser is never passed to a provider unchecked.
  const { messages, model } = parsed.data
  if (model !== undefined && !isSelectableModel(model)) {
    return c.json({ error: `Unknown model "${model}"` }, 400)
  }

  c.header("Content-Type", "application/x-ndjson; charset=utf-8")
  c.header("Cache-Control", "no-cache")

  // Fires when the client disconnects (e.g. the Stop button), which aborts
  // the provider's request too.
  const signal = c.req.raw.signal

  return stream(c, async (s) => {
    for await (const event of streamChat(messages, signal, { model })) {
      await s.write(JSON.stringify(event) + "\n")
    }
  })
})

export default {
  port: Number(process.env.PORT ?? 3000),
  fetch: app.fetch,
  // Bun closes connections idle for 10s by default. Reasoning models can
  // think silently for longer than that before the first token arrives.
  idleTimeout: 255,
}
