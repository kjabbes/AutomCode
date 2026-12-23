/**
 * One API description read from a link in this chat (the "API links" section of ARCHITECTURE.md). Plain data:
 * it lives in memory for the chat and is never written to disk.
 */

/** OpenAPI 3.x or Swagger 2.0 document, or any other JSON answer of an API */
export type ApiKind = 'openapi' | 'swagger' | 'json';

export interface ApiParam {
  name: string;
  /** path, query, header, cookie or formData */
  in: string;
  required: boolean;
  description?: string;
  /** the parameter's schema; for Swagger 2 the parameter itself holds the schema fields */
  schema?: unknown;
}

export interface ApiBody {
  /** media type, e.g. application/json */
  media: string;
  schema?: unknown;
}

export interface ApiResponse {
  /** status code, or "default" */
  code: string;
  description?: string;
  /** media type of the schema, if the response has one */
  media?: string;
  schema?: unknown;
}

export interface ApiOperation {
  /** upper case: GET, POST … */
  method: string;
  path: string;
  id?: string;
  summary?: string;
  description?: string;
  tags: string[];
  params: ApiParam[];
  /** request body content, one entry per media type */
  bodies: ApiBody[];
  bodyRequired: boolean;
  responses: ApiResponse[];
  /** names of the security schemes that apply; empty when the operation needs none */
  security: string[];
}

export interface LoadedApi {
  /** the link as read, normalized by URL */
  link: string;
  kind: ApiKind;
  /** "OpenAPI 3.0.3", "Swagger 2.0" or "JSON" */
  format: string;
  title: string;
  version?: string;
  summary?: string;
  /** absolute base URLs */
  servers: string[];
  /** one line per security scheme */
  auth: string[];
  operations: ApiOperation[];
  /** named schemas: components.schemas, or definitions in Swagger 2 */
  schemas: Record<string, unknown>;
  /** the document itself, for $ref lookups */
  doc: unknown;
  /** kind json: the top-level shape, one line per key */
  shape: string[];
  /** size of the text as read */
  bytes: number;
}
