export async function launch(executable: string, directory: string, vault: string) {
  const child = Bun.spawn([executable, "--vault", vault, "--port", "0", "--no-open"], {
    cwd: directory,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PATH: "",
      HOME: directory,
      USERPROFILE: directory,
      LOCALAPPDATA: directory,
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
    },
  });
  const ready = Promise.withResolvers<string>();
  let output = "";
  const stdout = (async () => {
    const reader = child.stdout.getReader(),
      decoder = new TextDecoder();
    let pending = "";
    try {
      for (;;) {
        // eslint-disable-next-line no-await-in-loop -- Bound memory and preserve stream chunk order.
        const next = await reader.read();
        if (next.done) break;
        const text = decoder.decode(next.value, { stream: true });
        output += text;
        pending += text;
        for (;;) {
          const end = pending.indexOf("\n");
          if (end < 0) break;
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          try {
            const event: unknown = JSON.parse(line);
            if (
              event &&
              typeof event === "object" &&
              "type" in event &&
              event.type === "native-server.ready" &&
              "origin" in event &&
              typeof event.origin === "string"
            )
              ready.resolve(event.origin);
          } catch {
            continue;
          }
        }
      }
    } finally {
      reader.releaseLock();
      ready.reject(new Error("Standalone process closed before readiness"));
    }
  })();
  const stderr = new Response(child.stderr).text();
  const timer = setTimeout(
    () => ready.reject(new Error("Standalone boot deadline exceeded")),
    15000,
  );
  let origin: string;
  try {
    origin = await ready.promise;
  } catch (error) {
    if (child.exitCode === null) child.kill("SIGTERM");
    await child.exited;
    await stdout;
    await stderr;
    throw error;
  } finally {
    clearTimeout(timer);
  }
  return {
    child,
    origin,
    async stop() {
      child.kill("SIGTERM");
      await child.exited;
      await stdout;
      return { output, error: await stderr };
    },
  };
}
