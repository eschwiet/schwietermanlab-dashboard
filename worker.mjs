const PUBLIC_PANELS = "https://data.hpcc.ucr.edu/api/public/dashboards/68d2e4f765fd4bcc825f3e7fb423eb3f/panels";
const PARTITION = "schwietermanlab";
const PANELS = { cores: 2, running: 5, queued: 6 };
const REFRESH_MS = 5 * 60 * 1000;
const WINDOW_MS = 3 * 24 * 60 * 60 * 1000;
const STALE_LIMIT_MS = 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * STALE_LIMIT_MS;
const CAPACITY = 640; // Inferred from UCR's allocated-core and utilization panels.
const HISTORY_KEY = "schwietermanlab-cpu-v1";

function parsePanel({ results }, start, end) {
  const entries = Object.values(results ?? {});
  if (!entries.length || entries.some(result => result.error || result.status >= 400)) {
    throw new Error("Grafana reported a panel query error");
  }

  const points = new Map();
  for (const result of entries) {
    for (const frame of result.frames ?? []) {
      const fields = frame.schema.fields;
      const timeIndex = fields.findIndex(field => field.type === "time");
      const valueIndex = fields.findIndex(field =>
        field.type === "number" && field.labels?.partition === PARTITION
      );
      if (timeIndex < 0 || valueIndex < 0) continue;
      const times = frame.data.values[timeIndex];
      const values = frame.data.values[valueIndex];
      if (times.length !== values.length) {
        throw new Error("Grafana returned mismatched timestamp and value arrays");
      }
      for (let index = 0; index < times.length; index++) {
        const time = times[index];
        const value = values[index];
        if (Number.isInteger(time) && time >= start && time <= end
            && Number.isFinite(value) && value >= 0) {
          points.set(time, value);
        }
      }
    }
  }
  return [...points].sort(([a], [b]) => a - b);
}

async function readPanel(panelId, start, end) {
  const body = JSON.stringify({
    from: String(start), to: String(end), intervalMs: REFRESH_MS, maxDataPoints: 864
  });
  const response = await fetch(`${PUBLIC_PANELS}/${panelId}/query`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error(`Grafana panel ${panelId} returned HTTP ${response.status}`);
  return parsePanel(await response.json(), start, end);
}

async function collect(end) {
  const start = end - WINDOW_MS;
  const entries = await Promise.all(Object.entries(PANELS).map(async ([metric, panelId]) => {
    return [metric, await readPanel(panelId, start, end)];
  }));
  const series = Object.fromEntries(entries);
  if (!series.cores.length) throw new Error("Grafana did not return the lab CPU series");
  return { start, end, series };
}

function mergeCpu(oldPoints, newPoints, end) {
  const merged = new Map();
  const cutoff = end - WEEK_MS - 2 * STALE_LIMIT_MS;
  for (const points of [oldPoints, newPoints]) {
    for (const [time, cores] of points) {
      if (time >= cutoff && time <= end) merged.set(Math.floor(time / REFRESH_MS) * REFRESH_MS, cores);
    }
  }
  return [...merged].sort(([a], [b]) => a - b);
}

function averageLoad(history, latest) {
  const end = Math.floor(latest / REFRESH_MS) * REFRESH_MS;
  return [1, 24, 168].map(hours => {
    const start = end - hours * STALE_LIMIT_MS;
    const expected = hours * 12;
    let coreSum = 0;
    let samples = 0;
    for (const [stamp, cores] of history) {
      if (stamp > start && stamp <= end) {
        coreSum += cores;
        samples++;
      }
    }
    const ready = history[0]?.[0] <= start + REFRESH_MS && samples > 0;
    return { hours, expected, samples, percent: ready ? 100 * coreSum / (samples * CAPACITY) : null };
  });
}

async function archiveCpu(store, end) {
  if (!store) return;
  const previous = await store.get(HISTORY_KEY, "json") ?? [];
  const last = previous.at(-1)?.[0];
  const start = last === undefined ? end - WINDOW_MS
    : Math.max(end - WINDOW_MS, last - STALE_LIMIT_MS);
  const fresh = await readPanel(PANELS.cores, start, end);
  if (fresh.length) await store.put(HISTORY_KEY, JSON.stringify(mergeCpu(previous, fresh, end)));
}

function usageResponse(snapshot) {
  return Response.json(
    snapshot ?? { error: "Public Grafana feed is currently unavailable" },
    { status: snapshot ? 200 : 503, headers: { "Cache-Control": "no-store" } }
  );
}

async function usage(request, context, store) {
  const now = Date.now();
  const cacheKey = new Request(new URL("/usage.json?v=cpu-history-1", request.url));
  const cache = caches.default;
  let cached;
  try {
    const response = await cache.match(cacheKey);
    if (response) cached = await response.json();
  } catch (error) {
    console.warn("Dashboard cache read failed", error.message);
  }
  if (cached && now - cached.attemptedAt < REFRESH_MS) {
    return usageResponse(cached.snapshot);
  }

  let snapshot;
  try {
    const live = await collect(now);
    let saved = [];
    try {
      saved = await store?.get(HISTORY_KEY, "json") ?? [];
    } catch (error) {
      console.warn("CPU archive read failed", error.message);
    }
    const cpu = live.series.cores;
    const history = mergeCpu(saved, cpu, now);
    snapshot = { ...live, capacity: CAPACITY, averages: averageLoad(history, cpu.at(-1)[0]), stale: false };
  } catch (error) {
    console.warn("Public Grafana refresh failed", error.message);
    if (cached?.snapshot && now - cached.snapshot.end < STALE_LIMIT_MS) {
      snapshot = { ...cached.snapshot, stale: true };
    }
  }

  const cacheEntry = Response.json(
    { attemptedAt: now, snapshot: snapshot ?? null },
    { headers: { "Cache-Control": "public, max-age=3600" } }
  );
  context.waitUntil(cache.put(cacheKey, cacheEntry).catch(error => {
    console.warn("Dashboard cache write failed", error.message);
  }));
  return usageResponse(snapshot);
}

export default {
  async fetch(request, env, context) {
    if (new URL(request.url).pathname !== "/usage.json") return env.ASSETS.fetch(request);
    if (request.method !== "GET") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
    }
    return usage(request, context, env.CPU_HISTORY);
  },
  async scheduled(controller, env) {
    await archiveCpu(env.CPU_HISTORY, controller.scheduledTime);
  }
};
