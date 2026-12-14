export interface JudgeRequest {
  system: string;
  user: string;
  /** JSON Schema of the answer. */
  schema: object;
  maxOutputTokens: number;
}

export interface JudgeResponse {
  text: string;
  inputTokens: number;
  outputTokens: number;
}

/** A language model service that can answer a judge prompt. */
export interface JudgeProvider {
  readonly name: string;
  readonly model: string;
  /** True if calls cost nothing. Any other provider needs a price for its model. */
  readonly isFree: boolean;
  /** Makes one attempt. Every failure is a JudgeCallError. */
  complete(request: JudgeRequest): Promise<JudgeResponse>;
}

export class JudgeCallError extends Error {
  override readonly name = 'JudgeCallError';

  /** The message is stored with the score, so it must not contain content or credentials. */
  constructor(
    message: string,
    readonly options: {
      isRetryable: boolean;
      /** False only if the provider cannot have charged for the call. */
      mayBeBilled: boolean;
      retryAfterMs?: number | undefined;
    },
  ) {
    super(message);
  }
}
