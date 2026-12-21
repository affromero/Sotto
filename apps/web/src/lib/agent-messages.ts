/** Convert a message array into a single prompt string for CLI-backed agents. */
export function serializeMessages(
  messages: Array<{ role: 'user' | 'assistant'; content: string }>
): string {
  if (messages.length === 1) {
    return messages[0].content;
  }

  return messages
    .map((m) => {
      const label = m.role === 'user' ? 'USER' : 'ASSISTANT';
      return `${label}: ${m.content}`;
    })
    .join('\n\n---\n\n');
}

/**
 * Append structured JSON Schema instructions to a system prompt for CLI-backed
 * providers that do not natively accept a structured-output schema parameter.
 */
export function appendJsonSchemaInstructions(
  system: string,
  jsonSchema?: { name: string; schema: Record<string, unknown> }
): string {
  if (!jsonSchema) return system;
  const serialized = JSON.stringify(jsonSchema.schema);
  if (system.includes(serialized)) return system;
  const instructions = `CRITICAL OUTPUT FORMAT:\nReturn ONLY a valid raw JSON value (no markdown code fences, no commentary) conforming to this exact JSON Schema (${jsonSchema.name}):\n${serialized}`;
  return system ? `${system}\n\n${instructions}` : instructions;
}

/** Strip optional markdown fences and surrounding prose from a JSON response. */
export function unwrapJsonResponse(content: string): string {
  const trimmed = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  const objStart = trimmed.indexOf('{');
  const objEnd = trimmed.lastIndexOf('}');
  const arrStart = trimmed.indexOf('[');
  const arrEnd = trimmed.lastIndexOf(']');
  if (objStart >= 0 && objEnd > objStart && (arrStart < 0 || objStart < arrStart)) {
    return trimmed.slice(objStart, objEnd + 1);
  }
  if (arrStart >= 0 && arrEnd > arrStart) {
    return trimmed.slice(arrStart, arrEnd + 1);
  }
  return trimmed;
}
