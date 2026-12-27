import { formatDataStreamPart, streamText, type CoreMessage, type TextStreamPart, type ToolSet } from "ai";
import {
  FIRST_CHUNK_TIMEOUT_MS,
  calculateCostUsd,
  isFailoverEligibleError,
  type ProviderTarget,
} from "./model";
import type { Turn } from "./turn";

const TURN_LIMIT_MS = 47_000;

/** Ask each provider in order until one answers. The answer and any tool results land on `turn`. */
export async function askModel(
  turn: Turn,
  providers: ProviderTarget[],
  system: string,
  history: CoreMessage[],
  tools: ToolSet
): Promise<void> {
  const deadline = turn.startedAt.getTime() + TURN_LIMIT_MS;
  for (const [i, target] of providers.entries()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0 || turn.signal?.aborted) return;
    turn.provider = target.provider;
    turn.modelId = target.modelId;
    turn.failedOver = i > 0;
    try {
      await streamFrom(turn, target, remaining, system, history, tools);
      if (hasOutcome(turn) || turn.text.trim()) return;
    } catch (err) {
      // Never retry on another provider once something changed or the user has seen text.
      if (hasOutcome(turn) || turn.writeInFlight || turn.text || turn.signal?.aborted) return;
      const isLast = i + 1 === providers.length;
      if (turn.refusal && isLast) return;
      if (!isFailoverEligibleError(err) || isLast) throw err;
    }
  }
}

function hasOutcome(turn: Turn): boolean {
  return Boolean(turn.preview || turn.committed || turn.uncertainWrite || turn.cartChanged);
}

/** One attempt with one provider. */
async function streamFrom(
  turn: Turn,
  target: ProviderTarget,
  remaining: number,
  system: string,
  history: CoreMessage[],
  tools: ToolSet
): Promise<void> {
  const attempt = new AbortController();
  const stop = () => attempt.abort();
  const timeout = setTimeout(stop, remaining);
  turn.signal?.addEventListener("abort", stop, { once: true });
  try {
    const result = streamText({
      model: target.model, system, tools: stopWithAttempt(tools, attempt.signal),
      messages: hideSavedAddress(history, turn.authUser.address),
      maxSteps: 10, maxRetries: 0, maxTokens: 2048, temperature: 0.2,
      abortSignal: attempt.signal,
      providerOptions: target.provider === "groq" ? { groq: { reasoningFormat: "parsed" } } : undefined,
      onStepFinish: (step) => {
        const input = step.usage?.promptTokens || 0;
        const output = step.usage?.completionTokens || 0;
        turn.promptTokens += input;
        turn.completionTokens += output;
        turn.costUsd += calculateCostUsd(target.modelId, input, output);
      },
    });
    await consumeFullStreamWithFirstChunkTimeout(result.fullStream, (delta) => {
      // After a preview or an order, our own receipt is the reply, not the model's text.
      if (turn.preview || turn.committed || turn.uncertainWrite) return;
      turn.text += delta;
      turn.dataStream?.write(formatDataStreamPart("text", delta));
    }, Math.min(remaining, FIRST_CHUNK_TIMEOUT_MS));
  } finally {
    clearTimeout(timeout);
    attempt.abort();
    turn.signal?.removeEventListener("abort", stop);
  }
}

/** A late tool call from an abandoned attempt must never reach the cart or orders. */
function stopWithAttempt(tools: ToolSet, signal: AbortSignal): ToolSet {
  const guarded: ToolSet = {};
  for (const [name, definition] of Object.entries(tools)) {
    const execute = definition.execute;
    guarded[name] = { ...definition, execute: async (args, options) => {
      if (signal.aborted || !execute) throw new Error("Attempt stopped");
      return execute(args, options);
    }};
  }
  return guarded;
}

function hideSavedAddress(history: CoreMessage[], address: string): CoreMessage[] {
  return history.map((message) => {
    if (typeof message.content !== "string" || !address) return message;
    return { ...message, content: message.content.replaceAll(address, "[saved address]") };
  }) as CoreMessage[];
}

/** Read the stream to the end, but give up if the first chunk takes too long. */
async function consumeFullStreamWithFirstChunkTimeout(
  stream: AsyncIterable<TextStreamPart<ToolSet>>,
  onTextDelta: (delta: string) => void,
  timeoutMs: number
): Promise<{ text: string; sawChunk: boolean }> {
  let fullText = "";
  let sawChunk = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const iterator = stream[Symbol.asyncIterator]();
  try {
    while (true) {
      let result: IteratorResult<TextStreamPart<ToolSet>>;
      if (!sawChunk) {
        let rejectTimeout: ((err: Error) => void) | null = null;
        const timeoutPromise = new Promise<IteratorResult<TextStreamPart<ToolSet>>>(
          (_, reject) => {
            rejectTimeout = reject;
          }
        );
        timer = setTimeout(() => {
          const timeoutErr = new Error(
            `LLM first-chunk timeout after ${timeoutMs}ms`
          );
          timeoutErr.name = "TimeoutError";
          rejectTimeout?.(timeoutErr);
        }, timeoutMs);
        result = await Promise.race([iterator.next(), timeoutPromise]);
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      } else {
        result = await iterator.next();
      }

      if (result.done) break;
      sawChunk = true;
      const part = result.value;

      if (part.type === "error") {
        throw part.error instanceof Error
          ? part.error
          : new Error(String(part.error));
      }

      if (part.type === "text-delta" && part.textDelta) {
        fullText += part.textDelta;
        onTextDelta(part.textDelta);
      }
    }
    return { text: fullText, sawChunk };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
