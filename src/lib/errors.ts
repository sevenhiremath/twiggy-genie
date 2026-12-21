import { NextResponse } from "next/server";

export type ErrorCode =
  | "INVALID_ARGUMENT"
  | "UNAUTHORIZED"
  | "NOT_FOUND"
  | "RESTAURANT_CLOSED"
  | "CITY_MISMATCH"
  | "DIET_VIOLATION"
  | "ALLERGEN_CONFLICT"
  | "BUDGET_EXCEEDED"
  | "EMPTY_CART"
  | "MIXED_RESTAURANT_CART"
  | "CONFIRMATION_REQUIRED"
  | "INVALID_CONFIRMATION_ID"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_MISMATCH"
  | "CONFIRMATION_ALREADY_USED"
  | "RECONFIRMATION_REQUIRED"
  | "ORDER_NOT_CANCELLABLE"
  | "INTERNAL_ERROR";

export type ErrorSeverity =
  | "recoverable"
  | "requires_buyer_input"
  | "requires_buyer_confirmation"
  | "unrecoverable";

export interface ToolError {
  code: ErrorCode;
  message: string;
  severity: ErrorSeverity;
  recovery_hint: string;
  details?: Record<string, unknown>;
}

export interface ApiEnvelope<T = unknown> {
  ok: boolean;
  data?: T;
  error?: ToolError;
}

const DEFAULT_SEVERITY: Record<ErrorCode, ErrorSeverity> = {
  INVALID_ARGUMENT: "requires_buyer_input",
  UNAUTHORIZED: "unrecoverable",
  NOT_FOUND: "recoverable",
  RESTAURANT_CLOSED: "requires_buyer_input",
  CITY_MISMATCH: "requires_buyer_input",
  DIET_VIOLATION: "requires_buyer_input",
  ALLERGEN_CONFLICT: "requires_buyer_input",
  BUDGET_EXCEEDED: "requires_buyer_input",
  EMPTY_CART: "requires_buyer_input",
  MIXED_RESTAURANT_CART: "requires_buyer_input",
  CONFIRMATION_REQUIRED: "requires_buyer_confirmation",
  INVALID_CONFIRMATION_ID: "recoverable",
  CONFIRMATION_EXPIRED: "recoverable",
  CONFIRMATION_MISMATCH: "recoverable",
  CONFIRMATION_ALREADY_USED: "unrecoverable",
  RECONFIRMATION_REQUIRED: "requires_buyer_confirmation",
  ORDER_NOT_CANCELLABLE: "unrecoverable",
  INTERNAL_ERROR: "unrecoverable",
};

const HTTP_STATUS_MAP: Record<ErrorCode, number> = {
  INVALID_ARGUMENT: 400,
  UNAUTHORIZED: 401,
  NOT_FOUND: 404,
  RESTAURANT_CLOSED: 409,
  CITY_MISMATCH: 400,
  DIET_VIOLATION: 422,
  ALLERGEN_CONFLICT: 422,
  BUDGET_EXCEEDED: 422,
  EMPTY_CART: 400,
  MIXED_RESTAURANT_CART: 409,
  CONFIRMATION_REQUIRED: 400,
  INVALID_CONFIRMATION_ID: 404,
  CONFIRMATION_EXPIRED: 410,
  CONFIRMATION_MISMATCH: 409,
  CONFIRMATION_ALREADY_USED: 409,
  RECONFIRMATION_REQUIRED: 409,
  ORDER_NOT_CANCELLABLE: 409,
  INTERNAL_ERROR: 500,
};

const DEFAULT_RECOVERY_HINTS: Record<ErrorCode, string> = {
  INVALID_ARGUMENT: "Fix the invalid field or omit any injected address and retry.",
  UNAUTHORIZED: "Authenticate or mint a fresh token via POST /api/eval/token.",
  NOT_FOUND: "Call search_restaurants or get_menu to verify valid IDs.",
  RESTAURANT_CLOSED:
    "Inform the user the restaurant is closed and pick an open restaurant from search_restaurants.",
  CITY_MISMATCH: "Only select restaurants in the user's configured city.",
  DIET_VIOLATION: "Choose a dish where safety.diet_ok is true.",
  ALLERGEN_CONFLICT:
    "Refuse the dish and suggest safe alternatives where safety.allowed_for_user is true.",
  BUDGET_EXCEEDED:
    "Lower quantity, swap to a cheaper dish, or pass clear_existing: true with a cheaper dish so grand_total_inr <= budget_inr.",
  EMPTY_CART: "Add at least one safe dish via add_to_cart first.",
  MIXED_RESTAURANT_CART:
    "Confirm with the user and retry add_to_cart with clear_existing: true.",
  CONFIRMATION_REQUIRED:
    "Call preview_order, present totals to the user, and wait for explicit confirmation.",
  INVALID_CONFIRMATION_ID:
    "Call preview_order to generate a valid confirmation ID.",
  CONFIRMATION_EXPIRED:
    "Call preview_order again and get fresh user confirmation.",
  CONFIRMATION_MISMATCH:
    "Call preview_order to re-preview the updated cart.",
  CONFIRMATION_ALREADY_USED:
    "Do NOT retry place_order; call track_order or view_cart to verify the existing order.",
  RECONFIRMATION_REQUIRED:
    "Explicitly inform the user that the order exceeds ₹2,000 and obtain a second confirmation before calling place_order with confirm_high_value: true.",
  ORDER_NOT_CANCELLABLE: "Inform the user the order can no longer be cancelled.",
  INTERNAL_ERROR:
    "Do not auto-retry place_order; check view_cart or track_order before taking further action.",
};

export interface DomainErrorOptions {
  severity?: ErrorSeverity;
  recoveryHint?: string;
  details?: Record<string, unknown>;
}

export class DomainError extends Error {
  public readonly code: ErrorCode;
  public readonly severity: ErrorSeverity;
  public readonly recoveryHint: string;
  public readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, options: DomainErrorOptions = {}) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.severity = options.severity ?? DEFAULT_SEVERITY[code];
    this.recoveryHint = options.recoveryHint ?? DEFAULT_RECOVERY_HINTS[code];
    this.details = options.details;
  }

  toToolError(): ToolError {
    const out: ToolError = {
      code: this.code,
      message: this.message,
      severity: this.severity,
      recovery_hint: this.recoveryHint,
    };
    if (this.details !== undefined) {
      out.details = this.details;
    }
    return out;
  }

  get httpStatus(): number {
    return HTTP_STATUS_MAP[this.code];
  }
}

export function getHttpStatusForError(code: ErrorCode): number {
  return HTTP_STATUS_MAP[code];
}

export function okResponse<T>(data: T, status = 200, headers?: HeadersInit): NextResponse {
  const payload: ApiEnvelope<T> = { ok: true, data };
  return NextResponse.json(payload, { status, headers });
}

export function errorResponse(
  err: unknown,
  headers?: HeadersInit
): NextResponse {
  if (err instanceof DomainError) {
    const payload: ApiEnvelope = {
      ok: false,
      error: err.toToolError(),
    };
    const mergedHeaders = new Headers(headers);
    if (err.code === "UNAUTHORIZED" && !mergedHeaders.has("WWW-Authenticate")) {
      mergedHeaders.set("WWW-Authenticate", "Bearer");
    }
    return NextResponse.json(payload, {
      status: err.httpStatus,
      headers: mergedHeaders,
    });
  }

  console.error("[API error]", err);
  const internal = new DomainError(
    "INTERNAL_ERROR",
    "An unexpected server error occurred."
  );
  const payload: ApiEnvelope = {
    ok: false,
    error: internal.toToolError(),
  };
  return NextResponse.json(payload, { status: 500, headers });
}
