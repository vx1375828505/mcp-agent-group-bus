export type ErrorCode =
  | "INVALID_ARGUMENT"
  | "UNAUTHORIZED"
  | "MESSAGE_NOT_FOUND"
  | "CLIENT_MSG_ID_CONFLICT"
  | "ATTACHMENT_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "NOT_FOUND"
  | "INTERNAL";

export class BusError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, httpStatus = 400, details?: unknown) {
    super(message);
    this.name = "BusError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

export function isBusError(error: unknown): error is BusError {
  return error instanceof BusError;
}
