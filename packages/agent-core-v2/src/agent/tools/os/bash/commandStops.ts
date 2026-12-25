const pendingCommandStops = new Set<Promise<void>>();

export function trackCommandStop(ended: Promise<void>): void {
  if (pendingCommandStops.has(ended)) return;
  pendingCommandStops.add(ended);
  void ended.then(() => pendingCommandStops.delete(ended));
}

export async function drainCommandStops(): Promise<void> {
  while (pendingCommandStops.size > 0) {
    await Promise.all(pendingCommandStops);
  }
}
