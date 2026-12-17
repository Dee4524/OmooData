import { t } from "./strings.ts";

export class ApiError extends Error {
  status: number;
  code: string;
  messageKey: string;
  constructor(status: number, code: string, messageKey: string) {
    super(t(messageKey));
    this.status = status;
    this.code = code;
    this.messageKey = messageKey;
  }
}
export const badRequest = (code = "VALIDATION_ERROR", key = "error.validation") => new ApiError(400, code, key);
export const unauthorized = () => new ApiError(401, "UNAUTHORIZED", "error.unauthorized");
export const notFound = () => new ApiError(404, "NOT_FOUND", "error.not_found");

export function errorBody(err: ApiError, requestId: string): object {
  return { error: { code: err.code, message_key: err.messageKey, message: err.message, request_id: requestId } };
}
