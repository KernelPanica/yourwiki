export type ApiErrorKind = 'authentication' | 'forbidden' | 'invalid' | 'missing' | 'conflict' | 'rate_limit' | 'unavailable' | 'unknown';

export interface DecodedApiError {
  status: number;
  kind: ApiErrorKind;
  code: string | null;
  requestId: string | null;
  messageKey: string | null;
  operationId: string | null;
  fieldErrors: Record<string, string[]>;
  retryable: boolean;
  recoveryActions: string[];
}

const statusKinds: Partial<Record<number, ApiErrorKind>> = {
  400: 'invalid', 401: 'authentication', 403: 'forbidden', 404: 'missing',
  409: 'conflict', 422: 'invalid', 429: 'rate_limit',
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown) => typeof value === 'string' && value.length > 0 ? value : null;

/** Decodes the client-facing information from the products' existing JSON responses. */
export function decodeApiError(status: number, body: unknown): DecodedApiError {
  const value = isRecord(body) ? body : {};
  const fieldErrors = new Map<string, string[]>();
  if (isRecord(value.fieldErrors)) {
    for (const [field, messages] of Object.entries(value.fieldErrors)) {
      if (Array.isArray(messages) && messages.every(message => typeof message === 'string'))
        fieldErrors.set(field, [...messages]);
    }
  } else if (Array.isArray(value.errors)) {
    for (const error of value.errors) {
      if (!isRecord(error) || typeof error.field !== 'string' || !error.field || typeof error.message !== 'string') continue;
      fieldErrors.set(error.field, [...(fieldErrors.get(error.field) ?? []), error.message]);
    }
  }
  return {
    status,
    kind: statusKinds[status] ?? (status >= 500 && status <= 599 ? 'unavailable' : 'unknown'),
    code: text(value.code) ?? text(value.error),
    requestId: text(value.requestId),
    messageKey: text(value.messageKey),
    operationId: text(value.operationId),
    fieldErrors: Object.fromEntries(fieldErrors),
    retryable: value.retryable === true,
    recoveryActions: Array.isArray(value.recoveryActions)
      ? value.recoveryActions.filter((action): action is string => typeof action === 'string')
      : [],
  };
}
