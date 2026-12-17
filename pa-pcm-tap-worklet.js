// SPDX-License-Identifier: GPL-3.0-or-later
// PlayAgain: the game's sound out of the GameCube/Wii frame, for an engine that sends it to another screen.
// Takes the core's stereo output, posts it to the page in blocks of BLOCK frames (interleaved
// Float32, ~21 ms at 48 kHz), and outputs silence (it hangs off a muted gain only to be pulled).
const BLOCK = 1024;

class PaPcmTap extends AudioWorkletProcessor {
	constructor() {
		super();
		this.buf = new Float32Array(BLOCK * 2);
		this.at = 0;
		this.on = true;
		this.port.onmessage = (e) => {
			if (e.data && e.data.type === 'off')
				this.on = false;
		};
	}

	process(inputs) {
		if (!this.on)
			return false;
		const input = inputs[0];
		if (!input || input.length === 0)
			return true;
		const left = input[0];
		const right = input[1] || input[0];
		for (let i = 0; i < left.length; i++) {
			this.buf[this.at++] = left[i];
			this.buf[this.at++] = right[i];
			if (this.at === this.buf.length) {
				const data = this.buf;
				this.port.postMessage(data, [data.buffer]);
				this.buf = new Float32Array(BLOCK * 2);
				this.at = 0;
			}
		}
		return true;
	}
}

registerProcessor('pa-pcm-tap', PaPcmTap);
