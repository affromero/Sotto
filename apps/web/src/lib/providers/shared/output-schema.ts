import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import type { GenerationRequest } from 'thesidedoor-core/ai';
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

function isGemini(api: SelectedApi) {
  return (
    api.transport === 'compatible' && api.baseUrl.replace(/\/+$/, '') === GEMINI_COMPATIBLE_ENDPOINT
  );
}

function reviewsTurns(value: unknown): boolean {
  if (!isSchema(value)) return false;
  if (Array.isArray(value.anyOf)) return value.anyOf.some(reviewsTurns);
  const properties = value.properties;
  return (
    isSchema(properties) &&
    isSchema(properties.narrativeWitness) &&
    isSchema(properties.passageWitness)
  );
}

/** The two listening reviews already include the entire contract in the
 * system prompt. Gemini can reject the extra grammar before generation. It
 * expands once per turn and uses closed empty maps for turns without links.
 * Both replies still go through the original schema and evidence checks. */
export function providerOutputFormat(
  api: SelectedApi,
  system: string,
  format: { name: string; schema: Schema } | undefined
): Pick<GenerationRequest, 'schema' | 'schemaName' | 'responseFormat'> {
  if (!format) return {};
  const { name, schema } = format;
  if (
    isGemini(api) &&
    (name === 'class_teaching_critic' || name === 'class_teaching_adjudicator')
  ) {
    const items = isSchema(schema.properties) && schema.properties.items;
    if (isSchema(items) && reviewsTurns(items.items) && system.includes(JSON.stringify(schema)))
      return { responseFormat: 'json_object' };
  }
  return { schema: providerOutputSchema(api, schema), schemaName: name };
}

export function providerOutputSchema(api: SelectedApi, schema: Schema | undefined) {
  if (!schema) return undefined;
  if (api.transport === 'anthropic' && schema.type === 'object' && isSchema(schema.properties)) {
    return jsonSchemaOutputFormat({ ...schema, type: 'object' }).schema;
  }
  if (isGemini(api)) {
    const compact = structuredClone(schema);
    simplifyGeminiBounds(compact);
    return compact;
  }
  return schema;
}
