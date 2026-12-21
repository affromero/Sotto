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

/** Keep the output contract visible to CLI transports that emit text deltas. */
export function appendJsonSchemaInstructions(
  system: string,
  jsonSchema?: { name: string; schema: Record<string, unknown> }
): string {
  if (!jsonSchema) return system;
  const serialized = JSON.stringify(jsonSchema.schema);
  if (system.includes(serialized)) return system;
  const instructions = `Return only raw JSON matching the ${jsonSchema.name} schema. Omit commentary and Markdown fences.\n${serialized}`;
  return system ? `${system}\n\n${instructions}` : instructions;
}

/** Keep refusals and malformed responses intact for the caller's validator. */
export function unwrapJsonResponse(content: string): string {
  const envelope = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(content.trim());
  return envelope?.[1] ?? content;
}
