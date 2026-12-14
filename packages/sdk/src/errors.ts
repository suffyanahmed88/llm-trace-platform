export type TraceErrorCode =
  /** The configuration is unusable; the tracer records nothing. */
  | 'disabled'
  /** An option was replaced or left out because the API would reject it. */
  | 'invalid_value'
  /** A payload could not be serialized or redacted, or is too large, and was left out. */
  | 'payload_omitted'
  /** The buffer is full or the tracer is shut down; items were dropped. */
  | 'dropped'
  /** The API rejected items, or could not be reached in time; they were dropped. */
  | 'delivery_failed';

/** Reported to `onError`. Messages never contain payloads or the API key. */
export class TraceError extends Error {
  override readonly name = 'TraceError';

  constructor(
    readonly code: TraceErrorCode,
    message: string,
    /** How many traces and spans were lost. */
    readonly lostItems = 0,
  ) {
    super(message);
  }
}

export type ErrorReporter = (error: TraceError) => void;

/** Wraps the host's handler, whose own errors must not surface inside traced code. */
export function safeReporter(onError: ErrorReporter | undefined): ErrorReporter {
  const handle = onError ?? warnOncePerCode();
  return (error) => {
    try {
      handle(error);
    } catch {
      // Nothing useful is left to do with an error from the error handler.
    }
  };
}

function warnOncePerCode(): ErrorReporter {
  const seen = new Set<TraceErrorCode>();
  return (error) => {
    if (seen.has(error.code)) return;
    seen.add(error.code);
    console.warn(`[llm-trace] ${error.message} (further "${error.code}" warnings are hidden)`);
  };
}
