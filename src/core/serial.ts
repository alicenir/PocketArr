/** Runs work with the same key one after the other, and different keys at the same time. */
export class Serial {
  readonly #last = new Map<string, Promise<unknown>>();

  run<T>(key: string, work: () => Promise<T>): Promise<T> {
    const next = (this.#last.get(key) ?? Promise.resolve()).then(work, work);
    this.#last.set(key, next);
    const done = () => { if (this.#last.get(key) === next) this.#last.delete(key); };
    next.then(done, done);
    return next;
  }
}
