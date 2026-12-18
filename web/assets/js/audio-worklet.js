class PassthroughProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.muted = false;
    this.port.onmessage = (event) => {
      if (event.data && event.data.type === 'mute') {
        this.muted = Boolean(event.data.muted);
      }
    };
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    if (this.muted || !input || input.length === 0 || !input[0]) {
      for (let ch = 0; ch < output.length; ch++) {
        output[ch].fill(0);
      }
      return true;
    }

    const monoIn = input[0];
    for (let ch = 0; ch < output.length; ch++) {
      output[ch].set(monoIn);
    }
    return true;
  }
}

registerProcessor('passthrough-processor', PassthroughProcessor);
