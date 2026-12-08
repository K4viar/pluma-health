import { createWorker, OEM, PSM, type Worker } from "tesseract.js";

let engine: Promise<Worker> | undefined;
let processing = false;
self.addEventListener(
  "message",
  (event: MessageEvent<{ id: number; image: Blob; assets: string }>) => {
    const { id, image, assets } = event.data;
    if (processing) return;
    processing = true;
    const error = () => {
      // eslint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated worker messages do not accept targetOrigin.
      self.postMessage({ id, ok: false });
    };
    const run = async () => {
      engine ??= createWorker("por", OEM.LSTM_ONLY, {
        workerPath: assets + "worker.min.js",
        corePath: assets + "core/",
        langPath: assets + "lang/",
        workerBlobURL: false,
        legacyCore: false,
        legacyLang: false,
        cacheMethod: "none",
        errorHandler: error,
      }).then(async (worker) => {
        await worker.setParameters({
          tessedit_pageseg_mode: PSM.AUTO,
          preserve_interword_spaces: "1",
        });
        return worker;
      });
      const worker = await engine;
      const { data } = await worker.recognize(image);
      // eslint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated worker messages do not accept targetOrigin.
      self.postMessage({ id, ok: true, text: data.text });
    };
    void run()
      .catch(error)
      .finally(() => {
        processing = false;
      });
  },
);
