export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;
  readonly retryAfter?: string;

  constructor(status: number, code: string, message: string, options: { details?: Record<string, unknown>; retryAfter?: string } = {}) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.details = options.details;
    this.retryAfter = options.retryAfter;
  }
}

export class RequestAbortedError extends Error {
  constructor() {
    super("request aborted");
    this.name = "RequestAbortedError";
  }
}

export function errorBody(code: string, message: string, details?: Record<string, unknown>): Record<string, unknown> {
  return { error: { code, message, ...(details ? { details } : {}) } };
}
