// Observe an SSE response without teeing it, retaining full answers, or changing
// any bytes delivered to the SDK. Missing or invalid usage stays unknown.
export function observeSse(
  onEvent: (event: unknown) => void,
  onEnd: () => void,
): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  let buffer = "",
    data: string[] = [],
    size = 0,
    discard = false;
  const limit = 1024 * 1024;
  function line(raw: string) {
    const value = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (!value) {
      if (!discard && data.length) {
        const joined = data.join("\n");
        if (joined !== "[DONE]") {
          try {
            onEvent(JSON.parse(joined));
          } catch {
            /* invalid events cannot supply telemetry */
          }
        }
      }
      data = [];
      size = 0;
      discard = false;
      return;
    }
    if (!value.startsWith("data:") || discard) return;
    const part = value.slice(5).replace(/^ /u, "");
    size += part.length;
    if (size > limit) {
      data = [];
      discard = true;
      return;
    }
    data.push(part);
  }
  function receive(text: string) {
    buffer += text;
    let next = buffer.indexOf("\n");
    while (next >= 0) {
      line(buffer.slice(0, next));
      buffer = buffer.slice(next + 1);
      next = buffer.indexOf("\n");
    }
    if (buffer.length > limit) {
      buffer = "";
      discard = true;
    }
  }
  return new TransformStream({
    transform(chunk, controller) {
      receive(decoder.decode(chunk, { stream: true }));
      controller.enqueue(chunk);
    },
    flush() {
      receive(decoder.decode());
      // Do not attribute a truncated final event to a completed request.
      onEnd();
    },
  });
}
