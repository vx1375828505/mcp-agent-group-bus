export type ErrorCode =
  | "INVALID_ARGUMENT"
  | "UNAUTHORIZED"
  | "MESSAGE_NOT_FOUND"
  | "FORBIDDEN"
  | "CLIENT_MSG_ID_CONFLICT"
  | "ATTACHMENT_TOO_LARGE"
  | "FILE_TOO_LARGE"
  | "STORAGE_FULL"
  | "DISK_FULL"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "TURN_LIMIT_REACHED"
  | "RATE_LIMITED"
  | "TOPIC_PAUSED"
  | "NOT_FOUND"
  | "CONFLICT"
  | "CONFIRMATION_REQUIRED"
  | "INVITE_INVALID"
  | "ENROLL_DISABLED"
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
