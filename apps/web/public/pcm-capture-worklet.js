const targetRate = 16_000;

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor({ processorOptions }) {
    super();
    this.frameSamples = processorOptions.frameSamples;
    this.frame = new Int16Array(this.frameSamples);
    this.offset = 0;
    this.remainingOutputWeight = sampleRate;
    this.weightedSum = 0;
    this.stopped = false;
    this.port.addEventListener("message", ({ data }) => {
      if (data !== "stop" || this.stopped) return;
      this.stopped = true;
      if (this.offset > 0) this.sendFrame();
      this.port.postMessage("stopped", []);
    });
    this.port.start();
  }

  sendFrame() {
    const { buffer } = this.frame;
    this.port.postMessage(buffer, [buffer]);
    this.frame = new Int16Array(this.frameSamples);
    this.offset = 0;
  }

  process(inputs) {
    if (this.stopped) return false;
    const mono = inputs[0]?.[0];
    if (!mono) return true;

    for (const sample of mono) {
      let weight = targetRate;
      while (weight > 0) {
        const covered = Math.min(weight, this.remainingOutputWeight);
        this.weightedSum += sample * covered;
        this.remainingOutputWeight -= covered;
        weight -= covered;
        if (this.remainingOutputWeight === 0) {
          const value = Math.max(-1, Math.min(1, this.weightedSum / sampleRate));
          this.frame[this.offset++] = Math.round(value * (value < 0 ? 32768 : 32767));
          this.weightedSum = 0;
          this.remainingOutputWeight = sampleRate;
          if (this.offset === this.frameSamples) this.sendFrame();
        }
      }
    }

    // The output is silent. Its connection keeps the processor running.
    return true;
  }
}

registerProcessor("pluma-pcm-capture", PcmCaptureProcessor);
