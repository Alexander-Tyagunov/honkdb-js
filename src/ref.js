// A link to a record that the same load inserts.

import { ConfigError } from "./errors.js";

/** The value for a link to the record of an earlier `insert` with this text in `ref`. */
export class Ref {
  // A private field, because a log shows all others.
  #label;

  constructor(label) {
    if (typeof label !== "string" || !label) {
      const detail = "the label of a Ref must be a text that is not empty";
      throw new ConfigError(null, { detail });
    }
    this.#label = label;
    Object.freeze(this);
  }

  get label() {
    return this.#label;
  }
}
