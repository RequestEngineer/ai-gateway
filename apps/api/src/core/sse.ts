export interface SseEvent {
  data: string;
  event?: string;
  id?: string;
}

export async function* parseSse(
  source: AsyncIterable<Uint8Array>,
): AsyncGenerator<SseEvent> {
  const decoder = new TextDecoder();
  let buffer = "",
    data: string[] = [],
    event: string | undefined,
    id: string | undefined;
  function line(value: string): SseEvent | undefined {
    if (value === "") {
      const result = data.length
        ? {
            ...(event ? { event } : {}),
            ...(id ? { id } : {}),
            data: data.join("\n"),
          }
        : undefined;
      data = [];
      event = undefined;
      id = undefined;
      return result;
    }
    if (value.startsWith(":")) return;
    const colon = value.indexOf(":");
    const field = colon === -1 ? value : value.slice(0, colon);
    let content = colon === -1 ? "" : value.slice(colon + 1);
    if (content.startsWith(" ")) content = content.slice(1);
    if (field === "data") data.push(content);
    if (field === "event") event = content;
    if (field === "id" && !content.includes("\0")) id = content;
  }
  for await (const chunk of source) {
    buffer += decoder.decode(chunk, { stream: true });
    if (buffer.length > 8 * 1024 * 1024)
      throw new Error("SSE event exceeds limit");
    while (true) {
      const match = /\r\n|\r|\n/.exec(buffer);
      if (!match || (match[0] === "\r" && match.index === buffer.length - 1))
        break;
      const result = line(buffer.slice(0, match.index));
      buffer = buffer.slice(match.index + match[0].length);
      if (result) yield result;
    }
  }
  buffer += decoder.decode();
  // Per SSE semantics, an unterminated final event is incomplete and must not be emitted.
  while (/\r\n|\r|\n/.test(buffer)) {
    const match = /\r\n|\r|\n/.exec(buffer)!;
    const result = line(buffer.slice(0, match.index));
    buffer = buffer.slice(match.index + match[0].length);
    if (result) yield result;
  }
}

export function encodeSse(data: unknown, event?: string): string {
  return `${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`;
}
