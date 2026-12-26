import { Session, sign, schemas, ensure, permitted, authorizeArgs, Args } from "./policy";
type Result = Record<string, unknown>;
type Store = (...args: (string | number)[]) => Promise<unknown>;
const eligible = [
  "get_commercial_analytics",
  "get_visit_analytics",
  "get_lead_time",
  "get_service_analytics",
];

// Source revision is managed by the data synchronizer. No revision means direct reads only.
export function cacheReader(store: Store) {
  const pending = new Map<string, Promise<Result>>();
  return async function read(
    s: Session,
    name: string,
    input: unknown,
    load: () => Promise<Result>,
  ): Promise<Result> {
    if (s.privateAR756 || (input as {version?:string}|null)?.version==="3.0") return load();
    if (!eligible.includes(name) || !s.modes.includes("cache")) return load();
    ensure(permitted(s, name), "UNSUPPORTED");
    ensure(schemas[name + "_in"].valid(input));
    authorizeArgs(s, name, input as Args);
    const versionKey = "mcp:v2:revision:" + s.venueId;
    const version = await store("GET", versionKey).catch(() => null);
    if (typeof version !== "string" || !version) return load();
    const key =
      "mcp:v2:authorized-aggregates:data:" +
      sign(
        s,
        s.organizationId,
        s.scopes,
        s.rights,
        s.modes,
        name,
        input,
        version,
        "America/Sao_Paulo",
        "2.0",
      );
    const raw = await store("GET", key).catch(() => null);
    if (typeof raw === "string") {
      try {
        const { value, proof }: { value: Result & { expiresAt: string; dataAsOf: string }; proof: string } =
          JSON.parse(raw);
        if (
          proof === sign(s, key, value) &&
          schemas[name + "_out"].valid(value) &&
          Date.parse(value.expiresAt) > Date.now() &&
          (await store("GET", versionKey)) === version
        ) {
          return {
            ...value,
            generatedAt: new Date().toISOString(),
            cacheStatus: "hit",
            freshnessSeconds: Math.max(0, Math.floor((Date.now() - Date.parse(value.dataAsOf)) / 1000)),
          };
        }
      } catch {
        /* Direct read after a malformed or unavailable cache entry. */
      }
    }
    const existing = pending.get(key);
    if (existing) return existing;
    const fresh = (async () => {
      const result = await load();
      if ((await store("GET", versionKey).catch(() => null)) !== version) return result;
      const value = {
        ...result,
        cacheStatus: "miss",
        expiresAt: new Date(Date.now() + 300000).toISOString(),
      };
      const saved = await store(
        "SET",
        key,
        JSON.stringify({ value, proof: sign(s, key, value) }),
        "EX",
        300,
      ).catch(() => null);
      return saved === "OK" ? value : result;
    })();
    pending.set(key, fresh);
    try {
      return await fresh;
    } finally {
      pending.delete(key);
    }
  };
}
