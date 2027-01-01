/**
 * HTTP client for FastAPI backend communication.
 *
 * Features:
 * - Automatically includes JWT from Supabase Auth
 * - Full request/response typing
 * - Consistent error handling
 * - Operation logging in development
 */

import {isAuthRetryableFetchError} from "@supabase/supabase-js";
import {failureMessage} from "@/integrations/api/failureMessage";
import {supabase} from "@/integrations/supabase/client";
import {t} from "@/lib/copy";
import type {components} from "@/types/api/schema";

/** The FastAPI origin (VITE_API_URL, else the local dev server). The ONE reader of the env var. */
export function getApiBaseUrl(): string {
  return import.meta.env.VITE_API_URL || "http://127.0.0.1:8000";
}

function createTraceId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `trace-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

/**
 * Standard API response (compatible with backend format).
 */
export interface ApiResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
  trace_id?: string;
}

/**
 * Options for API requests.
 */
export interface ApiRequestOptions extends Omit<RequestInit, "body"> {
  /**
   * The request payload BEFORE serialization — apiClient owns the
   * `JSON.stringify`. Typed `object` (not `unknown`) so a caller that
   * pre-stringifies fails to compile: a string body would be stringified
   * again and reach the server as a JSON string literal, which FastAPI
   * refuses with an envelope-less 422 (`model_attributes_type`) — the
   * template-publish outage class.
   */
  body?: object;
  /**
   * If true, do not include auth token.
   * Use for public endpoints.
   */
  skipAuth?: boolean;
  /**
   * Timeout in milliseconds (default: 60000).
   */
  timeout?: number;
}

/**
 * Custom error for API responses.
 */
export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number,
    public traceId?: string,
    public details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const NETWORK_ERROR = "NETWORK_ERROR";
const lostConnection = () => new ApiError(NETWORK_ERROR, t("common", "errors_connectionError"), 0);

/** The request never got an answer. */
export const isNoConnection = (error: unknown): boolean => error instanceof ApiError && error.code === NETWORK_ERROR;

/** Signs the request and sends it: what both clients share. */
async function send(
  endpoint: string,
  {body, skipAuth = false, headers: customHeaders = {}, ...init}: Omit<ApiRequestOptions, "timeout">,
): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Trace-Id": createTraceId(),
    ...Object.fromEntries(Object.entries(customHeaders).map(([k, v]) => [k, String(v)])),
  };

  if (!skipAuth) {
    const {data: {session}, error} = await supabase.auth.getSession();
    if (session?.access_token) {
      headers["Authorization"] = `Bearer ${session.access_token}`;
    } else if (isAuthRetryableFetchError(error)) {
      // The session may be good: it could not be renewed for want of a network.
      throw lostConnection();
    } else {
      throw new ApiError("AUTH_REQUIRED", t("common", "errors_authRequired"), 401);
    }
  }

  return fetch(`${getApiBaseUrl()}${endpoint}`, {...init, headers, body: body ? JSON.stringify(body) : undefined});
}

/** A browser reports a request that never got an answer as a TypeError, each in its own words. */
const orLostConnection = (error: unknown): never => {
  throw error instanceof TypeError ? lostConnection() : error;
};

/** The JSON of an answer; `undefined` when it is none, such as the page of a proxy. */
async function jsonOf(response: Response): Promise<unknown> {
  return response.json().catch((error: unknown) => {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  });
}

/** The error of an answer that is no success. The body is the envelope, something else that is JSON, or nothing. */
function refusal(response: Response, body: unknown): ApiError {
  // What is no JSON was not written by the API, so its status says nothing about what was asked:
  // a proxy answers 404 while the server starts again.
  const status = body === undefined && response.status < 500 ? 502 : response.status;
  const envelope = (body ?? {}) as Partial<ApiResponse>;
  // A route's own limit answers with a plain string there.
  const error = typeof envelope.error === "object" ? envelope.error : undefined;
  const code = error?.code ?? "UNKNOWN_ERROR";
  return new ApiError(
    code,
    failureMessage({status, code, message: error?.message, details: error?.details}),
    status,
    envelope.trace_id,
    error?.details,
  );
}

/**
 * Client for FastAPI requests.
 *
 * @param endpoint - Endpoint path (e.g. "/api/v1/extraction/sections")
 * @param options - Request options
 * @returns Promise with typed response
 * @throws ApiError if the request fails; its message is worded for the person
 *
 * @example
 * ```typescript
 * // POST request
 * const result = await apiClient<ExtractionResult>(
 *   '/api/v1/extraction/sections',
 *   {
 *     method: 'POST',
 *     body: { projectId: '...', articleId: '...' },
 *   }
 * );
 *
 * // GET request
 * const data = await apiClient<Project>('/api/v1/projects/123');
 * ```
 */
export async function apiClient<T>(
  endpoint: string,
  {timeout = 60000, ...options}: ApiRequestOptions = {}
): Promise<T> {
  // Keepalive requests survive page unload (autosave flush on pagehide,
  // route change, tab close). Attaching the timeout AbortController to a
  // keepalive fetch breaks the survivability contract on iOS Safari —
  // the unload tears down the JS context, the signal observer goes with
  // it, and the browser drops the in-flight request. Skip the timeout
  // wiring entirely for keepalive callers; they accept the keepalive's
  // own ~64KB cap and no client-side timeout in exchange for delivery.
  const controller = options.keepalive === true ? null : new AbortController();
  const timeoutId = controller
    ? setTimeout(() => controller.abort(), timeout)
    : undefined;

  if (import.meta.env.DEV) {
    console.warn(`[API] ${options.method || "GET"} ${endpoint}`);
  }

  try {
    const response = await send(endpoint, {...options, ...(controller && {signal: controller.signal})});
    clearTimeout(timeoutId);
    const body = await jsonOf(response);
    if (!response.ok || !(body as ApiResponse<T> | undefined)?.ok) throw refusal(response, body);
    return (body as ApiResponse<T>).data as T;
  } catch (error) {
    clearTimeout(timeoutId);
    if (error instanceof Error && error.name === "AbortError") {
      throw new ApiError("TIMEOUT", t("common", "errors_requestExpired"), 408);
    }
    return orLostConnection(error);
  }
}

/**
 * Result of {@link apiBlobClient}: a downloaded blob (200) or a queued
 * async job (202).
 */
export type ApiBlobResult =
  | { kind: "sync"; blob: Blob; filename: string }
  | { kind: "async"; job_id: string };

/**
 * Typed binary client for endpoints that return either a 200 blob
 * (inline download) or a 202 JSON `{ job_id }` (queued job).
 *
 * Same request and same errors as {@link apiClient}, but it does NOT
 * JSON-parse a successful binary body, and a caller's abort stays an
 * `AbortError`.
 */
export async function apiBlobClient(
  endpoint: string,
  options: Omit<ApiRequestOptions, "timeout"> = {},
  fallbackFilename = "download.bin",
): Promise<ApiBlobResult> {
  try {
    const response = await send(endpoint, options);
    const isJson = (response.headers.get("Content-Type") || "").toLowerCase().includes("application/json");
    if (response.status === 200 && !isJson) {
      const filename = /filename="?([^";\n]+)"?/.exec(response.headers.get("Content-Disposition") ?? "")?.[1].trim();
      return { kind: "sync", blob: await response.blob(), filename: filename ?? fallbackFilename };
    }

    const body = await jsonOf(response);
    if (response.status === 202) {
      const jobId = (body as ApiResponse<{ job_id?: unknown }> | undefined)?.data?.job_id;
      if (typeof jobId === "string") return { kind: "async", job_id: jobId };
    }
    throw refusal(response, body);
  } catch (error) {
    return orLostConnection(error);
  }
}

// =================== HELPERS FOR SPECIFIC ENDPOINTS ===================

/**
 * Zotero action types.
 */
export type ZoteroAction =
  | "save-credentials"
  | "test-connection"
  | "list-collections"
  | "fetch-items"
  | "fetch-attachments"
    | "download-attachment"
    | "sync-collection"
    | "sync-status"
    | "sync-retry-failed"
    | "sync-item-result";

/**
 * Client for Zotero endpoints.
 */
export async function zoteroClient<T>(
  action: ZoteroAction,
  body?: Record<string, unknown>
): Promise<T> {
  return apiClient<T>(`/api/v1/zotero/${action}`, {
    method: "POST",
    body,
  });
}


// Create one entry of a repeating section, with its singleton children, in
// one transaction. Replaces the browser-side PostgREST insert: the key value
// is recorded as a ReviewerDecision, which only the server may author.
export type EntryCreateRequest = components['schemas']['EntryCreateRequest'];

export type EntryCreateResponse = components['schemas']['EntryCreateResponse'];

export async function createEntry(
  body: EntryCreateRequest
): Promise<EntryCreateResponse> {
  return apiClient<EntryCreateResponse>("/api/v1/extraction/instances", {
    method: "POST",
    body,
  });
}

// Delete SEVERAL entries of a repeating section in one transaction. Not a
// loop of the browser's single PostgREST delete: an entry cascades to its
// children, its values and its reviewer decisions, so a batch that gets
// halfway leaves audit-bearing tables in a state no undo restores. The
// server validates the whole set before it touches a row.
export type EntryBulkDeleteRequest = components['schemas']['EntryBulkDeleteRequest'];

export type EntryBulkDeleteResponse = components['schemas']['EntryBulkDeleteResponse'];

export async function deleteEntries(
  body: EntryBulkDeleteRequest
): Promise<EntryBulkDeleteResponse> {
  return apiClient<EntryBulkDeleteResponse>("/api/v1/extraction/instances", {
    method: "DELETE",
    body,
  });
}

// Rename / re-key one entry of a repeating section (the run form's rename
// dialog). Shapes from the generated contract, like the manual-model call.
export type InstanceIdentityUpdateRequest =
  components['schemas']['InstanceIdentityUpdateRequest'];

export type InstanceIdentityUpdateResponse = components['schemas']['RunViewInstance'];

export async function updateInstanceIdentity(
  instanceId: string,
  body: InstanceIdentityUpdateRequest
): Promise<InstanceIdentityUpdateResponse> {
  return apiClient<InstanceIdentityUpdateResponse>(
    `/api/v1/extraction/instances/${instanceId}`,
    {method: "PATCH", body}
  );
}


