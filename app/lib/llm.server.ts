import Anthropic from '@anthropic-ai/sdk';

import type { LlmErrorCode } from '~/domain/llm-check';

import { anthropicKey } from './env.server';
import { log } from './log.server';
import { countLlmCall } from './metrics.server';
import { offInDemo } from './public-demo.server';

/**
 * The one way out to a language model. A provider takes what the app has to
 * say (system text and prompt), one piece of untrusted data and the JSON
 * schema of the reply, and gives back the parsed reply or one of a few named
 * errors, with the tokens used either way. It knows nothing of rules or
 * verdicts, so whatever else needs a model can use it, and a self-hosted
 * model is one more `LlmProvider`.
 *
 * The caller still has to validate `value` itself: a provider promises JSON,
 * not that it fits.
 */
export type LlmRequest = {
  model: string;
  /** who the model is and how it treats the data; ours */
  system: string;
  /** what to do this time; ours, or a manager's rules */
  prompt: string;
  /**
   * The untrusted part. It goes to the model as JSON in the result of a tool
   * the model did not really call, which is where the model expects text
   * that is not to be obeyed.
   */
  data: { tool: string; description: string; content: unknown };
  /** JSON Schema of the reply: every object closed, every property required */
  schema: Record<string, unknown>;
};

export type LlmUsage = { inputTokens: number; outputTokens: number };

export type LlmReply =
  | { ok: true; value: unknown; model: string; usage: LlmUsage }
  | { ok: false; error: LlmErrorCode; model: string | null; usage: LlmUsage };

export type LlmProvider = { complete: (request: LlmRequest) => Promise<LlmReply> };

/** One attempt may take this long. The job tries again, not the client. */
export const LLM_TIMEOUT_MS = 120_000;
/** Room for the reasons and the thinking before them. */
const MAX_TOKENS = 16_000;
const NOTHING: LlmUsage = { inputTokens: 0, outputTokens: 0 };

/**
 * Models the service can hand a declined request over from. Haiku has no
 * such fallback and rejects the parameter.
 */
const WITH_FALLBACK = /^claude-(opus|sonnet)-/;

/** Adds up every attempt inside the call: a declined one before a fallback is billed too. */
function usageOf(usage: Anthropic.Beta.BetaUsage): LlmUsage {
  const parts = usage.iterations?.length ? usage.iterations : [usage];
  let inputTokens = 0;
  let outputTokens = 0;
  for (const part of parts) {
    inputTokens +=
      part.input_tokens +
      (part.cache_creation_input_tokens ?? 0) +
      (part.cache_read_input_tokens ?? 0);
    outputTokens += part.output_tokens;
  }
  return { inputTokens, outputTokens };
}

/** The SDK's errors as ours, the narrow classes first. Null: not one of the SDK's. */
export function llmErrorOf(error: unknown): LlmErrorCode | null {
  if (error instanceof Anthropic.APIConnectionTimeoutError) return 'timeout';
  if (error instanceof Anthropic.APIConnectionError) return 'unavailable';
  if (error instanceof Anthropic.EnforcedSpendLimitReachedError) return 'billing';
  if (error instanceof Anthropic.RateLimitError) return 'rate_limited';
  if (error instanceof Anthropic.AuthenticationError) return 'not_authorised';
  if (error instanceof Anthropic.PermissionDeniedError) return 'not_authorised';
  if (error instanceof Anthropic.GatewayTimeoutError) return 'timeout';
  if (error instanceof Anthropic.InternalServerError) return 'unavailable';
  if (error instanceof Anthropic.APIError) {
    if (error.status === 402) return 'billing';
    if (error.status === 408 || error.status === 409) return 'unavailable';
    return error.status === 413 ? 'too_large' : 'bad_request';
  }
  return error instanceof Anthropic.AnthropicError ? 'unavailable' : null;
}

/** The Claude API. `fetch` is for tests, which look at the request and answer it themselves. */
export function anthropicProvider(apiKey: string, fetch?: typeof globalThis.fetch): LlmProvider {
  const client = new Anthropic({
    apiKey,
    // no other credential the environment may hold
    authToken: null,
    timeout: LLM_TIMEOUT_MS,
    // Each attempt is counted against the project's daily limit and the wait
    // between two is the job's, which survives a restart.
    maxRetries: 0,
    // at "debug" the client would print tasks and answers
    logLevel: 'warn',
    ...(fetch ? { fetch } : {}),
  });
  return {
    async complete(request) {
      const { tool, description, content } = request.data;
      const fallback = WITH_FALLBACK.test(request.model);
      let message: Anthropic.Beta.BetaMessage;
      try {
        message = await client.beta.messages.create({
          model: request.model,
          max_tokens: MAX_TOKENS,
          system: request.system,
          // the tool only names where the data comes from; it is never called
          tools: [
            {
              name: tool,
              description,
              input_schema: { type: 'object', properties: {}, additionalProperties: false },
            },
          ],
          tool_choice: { type: 'none' },
          messages: [
            { role: 'user', content: request.prompt },
            {
              role: 'assistant',
              content: [{ type: 'tool_use', id: 'toolu_data', name: tool, input: {} }],
            },
            {
              role: 'user',
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: 'toolu_data',
                  content: JSON.stringify(content),
                },
              ],
            },
          ],
          output_config: {
            effort: 'medium',
            format: { type: 'json_schema', schema: request.schema },
          },
          // Labeling data trips the safety classifiers now and then. The
          // service then asks the model it recommends for that; if that one
          // declines too, or there is none, the reply is a refusal.
          ...(fallback
            ? { fallbacks: 'default' as const, betas: ['server-side-fallback-2026-07-01'] }
            : {}),
        });
      } catch (error) {
        const code = llmErrorOf(error);
        if (!code) throw error;
        // for the operator: what kind and which request, never what was in it
        const about = error instanceof Anthropic.APIError ? error : null;
        log('warn', 'language model', {
          what: 'a call failed',
          result: code,
          status: about?.status,
          request: about?.requestID,
        });
        return { ok: false, error: code, model: null, usage: NOTHING };
      }
      const usage = usageOf(message.usage);
      const failed = (error: LlmErrorCode): LlmReply => ({
        ok: false,
        error,
        model: message.model,
        usage,
      });
      switch (message.stop_reason) {
        case 'end_turn':
          break;
        case 'refusal':
          return failed('refused');
        case 'max_tokens':
        case 'model_context_window_exceeded':
          return failed('cut_off');
        default:
          // `schema_enforcement_failed` and whatever may be added later
          return failed('malformed');
      }
      const text = message.content.findLast((block) => block.type === 'text');
      if (!text) return failed('malformed');
      try {
        return { ok: true, value: JSON.parse(text.text), model: message.model, usage };
      } catch {
        return failed('malformed');
      }
    },
  };
}

let replaced: LlmProvider | null | undefined;

/** For tests: every call goes to this provider. `null` is a server without a key, `undefined` puts the real rule back. */
export function setLlmProvider(provider: LlmProvider | null | undefined): void {
  replaced = provider;
}

/** The provider of this server with its calls counted, or null when it has no key. */
export function llmProvider(): LlmProvider | null {
  const provider = uncounted();
  if (!provider) return null;
  return {
    async complete(request) {
      const reply = await provider.complete(request);
      countLlmCall(request.model, reply);
      return reply;
    },
  };
}

function uncounted(): LlmProvider | null {
  if (offInDemo('model')) return null;
  if (replaced !== undefined) return replaced;
  // a test that forgot its fake must not reach the network, whatever key is around
  if (process.env.NODE_ENV === 'test') return null;
  const key = anthropicKey();
  return key ? anthropicProvider(key) : null;
}
