// Notices when a person has finished speaking, so that nobody has to find a stop button.

/** Fed with the loudness of the microphone many times a second. Loudness is 0 to 1. */
export class EndOfSpeech {
  #floor = -1;
  #loudSince = -1;
  #lastLoud = -1;
  #began = -1;
  spoke = false;

  /** @param {{ wait?: number, pause?: number }} [times] ms to wait for the first word, and of silence that ends an answer */
  constructor({ wait = 8000, pause = 1500 } = {}) {
    this.wait = wait;
    this.pause = pause;
  }

  /** @param {number} loudness @param {number} now in ms @returns {'listening' | 'finished' | 'nothing'} */
  hear(loudness, now) {
    if (this.#began < 0) { this.#began = now; this.#floor = Math.min(loudness, 0.035); } // Some people speak at once.
    const loud = loudness > Math.max(this.#floor * 2.2, 0.012);
    // The room's own noise: learned at once when it gets quieter, slowly when it gets louder.
    if (loudness < this.#floor) this.#floor = (this.#floor + loudness) / 2;
    else this.#floor += (loudness - this.#floor) * (loud ? 0.003 : 0.05);
    if (loud) {
      if (this.#loudSince < 0 || now - this.#lastLoud > 300) this.#loudSince = now;
      this.#lastLoud = now;
      // A door or a cough is shorter than a word.
      if (now - this.#loudSince >= 160) this.spoke = true;
    }
    if (this.spoke) return now - this.#lastLoud > this.pause ? 'finished' : 'listening';
    return now - this.#began > this.wait ? 'nothing' : 'listening';
  }
}
