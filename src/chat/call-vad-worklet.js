/**
 * 通话麦克风采集 worklet（以 ?url 引入，不参与 TS 编译）。
 * 16k 采样率下每 100ms 切一块 Int16 PCM，并附 RMS 供本地 VAD 判定开口/说完。
 */
class CallVadProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.chunk = new Float32Array(1600)
    this.offset = 0
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (!channel) return true

    for (let i = 0; i < channel.length; i++) {
      this.chunk[this.offset++] = channel[i]
      if (this.offset < this.chunk.length) continue

      let sum = 0
      const pcm = new Int16Array(this.chunk.length)
      for (let j = 0; j < this.chunk.length; j++) {
        const v = Math.max(-1, Math.min(1, this.chunk[j]))
        sum += v * v
        pcm[j] = v < 0 ? v * 0x8000 : v * 0x7fff
      }
      this.port.postMessage(
        { rms: Math.sqrt(sum / this.chunk.length), pcm: pcm.buffer },
        [pcm.buffer],
      )
      this.offset = 0
    }
    return true
  }
}

registerProcessor("call-vad", CallVadProcessor)
