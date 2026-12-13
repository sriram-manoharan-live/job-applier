import type { IncomingMessage, ServerResponse } from 'node:http';

/** A refusal with a status and a fixed message. Messages never carry a value the candidate sent. */
export class HttpError extends Error {
  readonly status: number;
  readonly details: Record<string, unknown> | undefined;

  constructor(status: number, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/** Largest request body accepted: a profile is a few kilobytes. */
export const MAX_BODY = 1024 * 1024;

/** The request body as JSON, refused when it is too large or not JSON. */
export async function readJson(request: IncomingMessage, limit = MAX_BODY): Promise<unknown> {
  if (Number(request.headers['content-length'] ?? 0) > limit) throw new HttpError(413, 'Request body is too large');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Request body is too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON');
  }
}

/** A plain JSON object, as every API body is. */
export function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new HttpError(400, 'Request body must be a JSON object');
  }
  return value as Record<string, unknown>;
}

export function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify(body));
}

export function sendBody(response: ServerResponse, status: number, type: string, body: Buffer | string): void {
  response.statusCode = status;
  response.setHeader('Content-Type', type);
  response.end(body);
}
