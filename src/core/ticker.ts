const WORKER_SOURCE = `
let id = null;
onmessage = (e) => {
  clearInterval(id);
  id = null;
  if (e.data && e.data.interval > 0) id = setInterval(() => postMessage(0), e.data.interval);
};
`;

/**
 * An interval timer that runs in a Worker. Main-thread timers are throttled heavily when the tab
 * is in the background; worker timers much less so. The timer only needs to be roughly regular:
 * exact timing comes from the timestamps the scheduler attaches to each event.
 */
export class Ticker {
  private worker: Worker | null = null;
  private callback: () => void = () => {};

  start(intervalMs: number, callback: () => void): void {
    this.callback = callback;
    if (!this.worker) {
      const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
      this.worker = new Worker(url);
      this.worker.onmessage = () => this.callback();
    }
    this.worker.postMessage({ interval: intervalMs });
  }

  stop(): void {
    this.worker?.postMessage({ interval: 0 });
  }
}
