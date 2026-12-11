import { expect, test } from "bun:test";
import { EncryptedRestoreUploads } from "../src/services/native-uploads";
import { AppError } from "@pluma/shared/errors";
function pendingBody(value: number) {
  const waiting = Promise.withResolvers<void>();
  let controller: ReadableStreamDefaultController<Uint8Array>,
    cancelled = false;
  const body = new ReadableStream<Uint8Array>(
    {
      start(stream) {
        controller = stream;
        stream.enqueue(new Uint8Array(65536).fill(value));
      },
      pull() {
        waiting.resolve();
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return {
    body,
    waiting: waiting.promise,
    finish: () => controller.close(),
    cancelled: () => cancelled,
  };
}
test("owner discard removes completed uploads while global clear still removes every owner's state", async () => {
  const uploads = new EncryptedRestoreUploads();
  try {
    const a = await uploads.receive("admin-a", new Blob(["SYNTHETIC_A"]).stream()),
      b = await uploads.receive("admin-b", new Blob(["SYNTHETIC_B"]).stream());
    uploads.discard("admin-a");
    expect(() => uploads.read("admin-a", a.uploadId)).toThrow(AppError);
    expect(uploads.read("admin-b", b.uploadId).bytes.toString()).toBe("SYNTHETIC_B");
    const fresh = await uploads.receive("admin-a", new Blob(["SYNTHETIC_NEW_A"]).stream());
    expect(uploads.read("admin-a", fresh.uploadId).bytes.toString()).toBe("SYNTHETIC_NEW_A");
    uploads.clear();
    expect(() => uploads.read("admin-a", fresh.uploadId)).toThrow(AppError);
    expect(() => uploads.read("admin-b", b.uploadId)).toThrow(AppError);
  } finally {
    uploads.close();
  }
});
test("owner discard cancels that pending stream without publishing a receipt or cancelling another stream", async () => {
  const uploads = new EncryptedRestoreUploads(),
    a = pendingBody(65),
    b = pendingBody(66);
  try {
    const first = uploads.receive("admin-a", a.body).then(
        () => {
          throw new Error("Discarded upload published a receipt");
        },
        (error: unknown) => error,
      ),
      second = uploads.receive("admin-b", b.body);
    await Promise.all([a.waiting, b.waiting]);
    uploads.discard("admin-a");
    expect(await first).toMatchObject({ status: 409 });
    expect(a.cancelled()).toBe(true);
    expect(b.cancelled()).toBe(false);
    b.finish();
    const result = await second;
    expect(result.sizeBytes).toBe(65536);
    expect(uploads.read("admin-b", result.uploadId).bytes.equals(Buffer.alloc(65536, 66))).toBe(
      true,
    );
  } finally {
    uploads.close();
  }
});
