import { performance } from "node:perf_hooks";

const { SCHEDULE_BENCH_URL, SCHEDULE_BENCH_TOKEN, SCHEDULE_BENCH_VENUE, SCHEDULE_BENCH_DATE } = process.env;
if (!SCHEDULE_BENCH_URL || !SCHEDULE_BENCH_TOKEN || !SCHEDULE_BENCH_VENUE || !SCHEDULE_BENCH_DATE) {
    throw new Error("Informe URL, TOKEN, VENUE e DATE de homologação nas variáveis SCHEDULE_BENCH_*.");
}

const total = 100;
const concurrency = 10;
const headers = { Authorization: "Bearer " + SCHEDULE_BENCH_TOKEN };

async function request(mode, cursor) {
    const base = SCHEDULE_BENCH_URL.replace(/\/$/, "");
    const url = new URL(base + "/venue/" + encodeURIComponent(SCHEDULE_BENCH_VENUE) + "/schedule/opportunities");
    url.searchParams.set("date", SCHEDULE_BENCH_DATE);
    url.searchParams.set("mode", mode);
    if (cursor) url.searchParams.set("cursor", cursor);
    const start = performance.now();
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
    const result = await response.json();
    const data = result.data;
    if (!response.ok || data?.availability !== "free" || !Array.isArray(data.items) || data.items.length > 5) {
        throw new Error("Resposta inválida no modo " + mode + " (HTTP " + response.status + ").");
    }
    return { elapsed: performance.now() - start, nextCursor: data.nextCursor };
}

for (const [mode, target] of [["exact", 300], ["nearby", 500]]) {
    const first = await request(mode);
    if (!first.nextCursor) throw new Error("A massa de " + mode + " precisa produzir pelo menos duas páginas.");
    await Promise.all(Array.from({ length: concurrency }, () => request(mode, first.nextCursor)));
    const durations = [];
    for (let batch = 0; batch < total / concurrency; batch++) {
        const samples = await Promise.all(Array.from({ length: concurrency }, (_, index) =>
            request(mode, index % 2 === 0 ? null : first.nextCursor)));
        durations.push(...samples.map(({ elapsed }) => elapsed));
    }
    durations.sort((a, b) => a - b);
    const p95 = Math.round(durations[Math.ceil(total * 0.95) - 1]);
    console.log({ mode, total, concurrency, firstMs: Math.round(first.elapsed), httpP95Ms: p95, targetMs: target });
    if (p95 > target) process.exitCode = 1;
}
