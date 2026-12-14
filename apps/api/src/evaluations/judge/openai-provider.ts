import { z } from 'zod';
import {
  JudgeCallError,
  type JudgeProvider,
  type JudgeRequest,
  type JudgeResponse,
} from './provider.js';

const responseSchema = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string(),
        message: z.object({
          content: z.string().nullable(),
          refusal: z.string().nullish(),
        }),
      }),
    )
    .min(1),
  usage: z.object({ prompt_tokens: z.int().min(0), completion_tokens: z.int().min(0) }),
});

const errorSchema = z.object({ error: z.object({ type: z.string().nullish() }) });

export interface OpenAiOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
}

/**
 * Adapter for the OpenAI Chat Completions API with structured outputs:
 * https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
 */
export class OpenAiJudgeProvider implements JudgeProvider {
  readonly name = 'openai';
  readonly isFree = false;
  readonly model: string;

  constructor(private readonly options: OpenAiOptions) {
    this.model = options.model;
  }

  async complete(request: JudgeRequest): Promise<JudgeResponse> {
    const response = await this.send(request);
    if (!response.ok) throw await httpError(response);

    const body = responseSchema.safeParse(await response.json().catch(() => undefined));
    if (!body.success) {
      // Without token counts the cost is unknown, so the call stays charged to the budget.
      throw new JudgeCallError('The judge API sent an unexpected response', {
        isRetryable: false,
        mayBeBilled: true,
      });
    }
    const { choices, usage } = body.data;
    const choice = choices[0];
    return {
      // A refusal or a cut-off answer is not valid JSON, and is handled as such by the caller.
      text: choice?.finish_reason === 'stop' ? (choice.message.content ?? '') : '',
      inputTokens: usage.prompt_tokens,
      outputTokens: usage.completion_tokens,
    };
  }

  private async send({ system, user, schema, maxOutputTokens }: JudgeRequest): Promise<Response> {
    const { baseUrl, apiKey, model, timeoutMs } = this.options;
    try {
      return await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
          max_completion_tokens: maxOutputTokens,
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'verdict', strict: true, schema },
          },
        }),
        // A redirect could send the key and the data to another host.
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const isTimeout = error instanceof Error && error.name === 'TimeoutError';
      throw new JudgeCallError(
        isTimeout ? 'The judge API did not answer in time' : 'The judge API could not be reached',
        { isRetryable: true, mayBeBilled: true },
      );
    }
  }
}

async function httpError(response: Response): Promise<JudgeCallError> {
  const { status, headers } = response;
  const body = errorSchema.safeParse(await response.json().catch(() => undefined));
  const type = body.data?.error.type;
  // Waiting does not help if the account has no credit left, although the status is 429 as well.
  const isRetryable =
    status === 408 || status >= 500 || (status === 429 && type !== 'insufficient_quota');
  const retryAfter = Number(headers.get('retry-after') ?? NaN);
  // The type is a fixed word. The message is left out: it can quote parts of the key.
  const detail = type == null || !/^[a-z_]{1,50}$/.test(type) ? '' : ` (${type})`;
  return new JudgeCallError(`The judge API answered with status ${status}${detail}`, {
    isRetryable,
    mayBeBilled: status >= 500,
    retryAfterMs: Number.isFinite(retryAfter) ? retryAfter * 1_000 : undefined,
  });
}
