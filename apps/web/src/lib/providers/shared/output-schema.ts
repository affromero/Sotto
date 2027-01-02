import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import type { SelectedApi } from 'thesidedoor-core/ai/providers';
import { GEMINI_COMPATIBLE_ENDPOINT } from './api-selection';

type Schema = Record<string, unknown>;

function isSchema(value: unknown): value is Schema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Gemini expands bounded arrays and numbers into grammar states. Keep those instructions
// in the description. The caller still validates each answer against the original schema.
function simplifyGeminiBounds(schema: unknown): void {
  if (!isSchema(schema)) return;
  const hints: string[] = [];
  for (const key of ['minimum', 'maximum', 'minItems', 'maxItems']) {
    const value = schema[key];
    if (typeof value !== 'number' || (key === 'minItems' && value <= 1)) continue;
    hints.push(`${key}: ${value}`);
    delete schema[key];
  }
  if (hints.length) {
    schema.description = [schema.description, hints.join(', ')].filter(Boolean).join('\n');
  }
  // Descend only through schema positions. A field or a literal can itself be named "maximum".
  for (const children of [schema.properties, schema.$defs, schema.definitions]) {
    if (isSchema(children)) Object.values(children).forEach(simplifyGeminiBounds);
  }
  for (const children of [
    schema.items,
    schema.prefixItems,
    schema.anyOf,
    schema.allOf,
    schema.oneOf,
    schema.additionalProperties,
  ]) {
    if (Array.isArray(children)) children.forEach(simplifyGeminiBounds);
    else simplifyGeminiBounds(children);
  }
}

export function providerOutputSchema(api: SelectedApi, schema: Schema | undefined) {
  if (!schema) return undefined;
  if (api.transport === 'anthropic' && schema.type === 'object' && isSchema(schema.properties)) {
    return jsonSchemaOutputFormat({ ...schema, type: 'object' }).schema;
  }
  if (
    api.transport === 'compatible' &&
    api.baseUrl.replace(/\/+$/, '') === GEMINI_COMPATIBLE_ENDPOINT
  ) {
    const compact = structuredClone(schema);
    simplifyGeminiBounds(compact);
    return compact;
  }
  return schema;
}
