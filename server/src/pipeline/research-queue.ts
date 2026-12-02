export type ResearchRequest = { id: string; priority: number };

/** Replaceable per-client demand. The concurrency limit covers discovery AND narrative generation. */
export class ResearchQueue<Owner> {
  private plans = new Map<Owner, ResearchRequest[]>();
  private jobs = new Map<string, { running: boolean; sequence: number }>();
  private sequence = 0;
  private running = 0;

  constructor(
    private run: (id: string, priority: number) => Promise<void>,
    private dropped: (id: string) => void = () => {},
    private concurrency = 2,
  ) {}

  has(id: string) {
    return this.jobs.has(id);
  }

  private priority(id: string) {
    return Math.min(...[...this.plans.values()].flatMap((plan) => plan.filter((r) => r.id === id).map((r) => r.priority)));
  }

  replace(owner: Owner, requests: ResearchRequest[]) {
    this.plans.set(owner, requests);
    for (const [id, job] of this.jobs) {
      if (!job.running && !Number.isFinite(this.priority(id))) {
        this.jobs.delete(id);
        this.dropped(id);
      }
    }
    for (const { id } of requests) {
      if (!this.jobs.has(id)) this.jobs.set(id, { running: false, sequence: this.sequence++ });
    }
    this.pump();
  }

  remove(owner: Owner) {
    this.replace(owner, []);
    this.plans.delete(owner);
  }

  private pump() {
    for (;;) {
      const next = [...this.jobs]
        .filter(([, job]) => !job.running)
        .sort(([a, x], [b, y]) => this.priority(a) - this.priority(b) || x.sequence - y.sequence)[0];
      if (!next) return;
      const [id, job] = next;
      const priority = this.priority(id);
      if (this.running >= this.concurrency + (priority === 0 ? 1 : 0)) return;
      job.running = true;
      this.running++;
      // Deferring execution permits a synchronous replacement to remove demand before discovery starts.
      void Promise.resolve()
        .then(async () => {
          if (Number.isFinite(this.priority(id))) await this.run(id, this.priority(id));
        })
        .catch((error) => console.error("Research job failed", id, error))
        .finally(() => {
          this.jobs.delete(id);
          for (const [owner, plan] of this.plans) this.plans.set(owner, plan.filter((r) => r.id !== id));
          this.running--;
          this.pump();
        });
    }
  }

  info() {
    return {
      running: this.running,
      queued: [...this.jobs]
        .filter(([, j]) => !j.running)
        .sort(([a, x], [b, y]) => this.priority(a) - this.priority(b) || x.sequence - y.sequence)
        .map(([id]) => id),
      inflight: [...this.jobs.keys()],
    };
  }
}
