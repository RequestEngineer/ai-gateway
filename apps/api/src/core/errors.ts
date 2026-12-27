import type { Protocol } from "./contracts";

export class GatewayError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly param: string | null = null,
  ) {
    super(message);
  }
}

export function errorBody(
  error: unknown,
  protocol: Protocol,
  _requestId: string,
) {
  const err =
    error instanceof GatewayError
      ? error
      : new GatewayError(
          502,
          "api_error",
          "The request could not be completed. Try again later.",
        );
  if (protocol === "messages") {
    const type =
      err.status === 401
        ? "authentication_error"
        : err.status === 403
          ? "permission_error"
          : err.status === 404
            ? "not_found_error"
            : err.status === 429
              ? "rate_limit_error"
              : err.status < 500
                ? "invalid_request_error"
                : "api_error";
    return { type: "error", error: { type, message: err.message } };
  }
  return {
    error: {
      message: err.message,
      type: err.code,
      param: err.param,
      code: err.code,
    },
  };
}

export function upstreamError(status: number): GatewayError {
  if (status === 429)
    return new GatewayError(
      429,
      "rate_limit_error",
      "This model is temporarily busy. Try again later.",
    );
  if (status === 400 || status === 422)
    return new GatewayError(
      400,
      "invalid_request_error",
      "The selected model does not support this request.",
    );
  return new GatewayError(
    502,
    "api_error",
    "The selected model is temporarily unavailable.",
  );
}
