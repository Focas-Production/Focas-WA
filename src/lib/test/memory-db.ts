/**
 * Just enough of the Supabase client for engine tests: tables are arrays,
 * and filters, writes, counts and one unique rule behave like the real thing.
 */
export type Row = Record<string, unknown>;

export function memoryDb() {
  const tables: Record<string, Row[]> = {};
  const rpcs: [string, Row][] = [];
  let nextId = 0;

  const from = (table: string) => {
    const tests: ((r: Row) => boolean)[] = [];
    let type: "select" | "insert" | "update" | "delete" = "select";
    let payload: unknown;
    let head = false;
    let sort: { key: string; asc: boolean } | null = null;
    let max = Infinity;
    const get = (r: Row, path: string) => {
      const [base, key] = path.split("->>");
      const at = base.split(".").reduce<unknown>((v, k) => (v as Row | undefined)?.[k], r);
      return key ? (at as Row | undefined)?.[key] : at;
    };
    const cmp = (a: unknown, b: unknown) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);

    const run = () => {
      const all = (tables[table] ??= []);
      if (type === "insert") {
        const rows = (Array.isArray(payload) ? payload : [payload]) as Row[];
        if (table === "api_idempotency_keys") {
          if (rows.some((m) => all.some((r) => r.api_key_id === m.api_key_id && r.key === m.key))) {
            return { data: null, error: { code: "23505", message: "duplicate key value" }, count: 0 };
          }
          all.push(...rows.map((r) => ({ status: null, response: null, created_at: new Date().toISOString(), ...r })));
          return { data: null, error: null, count: rows.length };
        }
        const made = rows.map((r) => ({
          id: `${table}-${++nextId}`,
          ...(table === "flow_runs" && {
            reprompt_count: 0,
            wake_at: null,
            last_advanced_at: new Date().toISOString(),
            started_at: new Date(Date.now() + nextId).toISOString(),
          }),
          // A generated column in Postgres (migration 022).
          ...(table === "contacts" && { phone_normalized: String(r.phone ?? "").replace(/\D/g, "") }),
          ...r,
        }));
        const clash =
          table === "flow_runs" &&
          made.some((m) =>
            all.some((r) => r.status === "active" && r.contact_id === (m as Row).contact_id),
          );
        if (clash) return { data: null, error: { message: "duplicate key value" }, count: 0 };
        all.push(...made);
        return { data: structuredClone(made), error: null, count: made.length };
      }
      let rows = all.filter((r) => tests.every((t) => t(r)));
      if (type === "update") rows.forEach((r) => Object.assign(r, payload));
      if (type === "delete") tables[table] = all.filter((r) => !rows.includes(r));
      const count = rows.length;
      if (sort) {
        const { key, asc } = sort;
        rows = [...rows].sort((a, b) => cmp(a[key], b[key]) * (asc ? 1 : -1));
      }
      // Copies: the engine must not see later writes through old rows.
      rows = rows.slice(0, max).map((r) => structuredClone(r));
      return { data: head ? null : rows, error: null, count };
    };
    const one = async () => {
      const { data, error } = run();
      return { data: data?.[0] ?? null, error };
    };
    const where = (test: (r: Row) => boolean) => (tests.push(test), builder);
    const builder: Row = {
      select: (_c?: string, o?: { head?: boolean }) => ((head = !!o?.head), builder),
      insert: (p: unknown) => ((type = "insert"), (payload = p), builder),
      update: (p: unknown) => ((type = "update"), (payload = p), builder),
      upsert: (p: unknown, o?: { onConflict?: string; ignoreDuplicates?: boolean }) => {
        type = "insert";
        payload = p;
        if (o?.onConflict) {
          const keys = o.onConflict.split(",");
          payload = ((Array.isArray(p) ? p : [p]) as Row[]).filter((r) => {
            const old = (tables[table] ?? []).find((e) => keys.every((k) => e[k] != null && e[k] === r[k]));
            if (old && !o.ignoreDuplicates) Object.assign(old, r);
            return !old;
          });
        }
        return builder;
      },
      delete: () => ((type = "delete"), builder),
      eq: (k: string, v: unknown) => where((r) => get(r, k) === v),
      neq: (k: string, v: unknown) => where((r) => get(r, k) !== v),
      is: (k: string, v: unknown) => where((r) => (get(r, k) ?? null) === v),
      not: (k: string, _op: "is", v: null) => where((r) => (get(r, k) ?? null) !== v),
      in: (k: string, v: unknown[]) => where((r) => v.includes(get(r, k))),
      like: (k: string, p: string) => where((r) => String(get(r, k) ?? "").endsWith(p.replace(/^%/, ""))),
      lt: (k: string, v: unknown) => where((r) => get(r, k) != null && cmp(get(r, k), v) < 0),
      contains: (k: string, v: unknown[]) => where((r) => v.every((x) => (get(r, k) as unknown[] | undefined)?.includes(x))),
      gt: (k: string, v: unknown) => where((r) => get(r, k) != null && cmp(get(r, k), v) > 0),
      lte: (k: string, v: unknown) => where((r) => get(r, k) != null && cmp(get(r, k), v) <= 0),
      filter: (k: string, _op: string, v: unknown) => where((r) => get(r, k) === v),
      order: (key: string, o?: { ascending?: boolean }) => ((sort = { key, asc: o?.ascending !== false }), builder),
      limit: (n: number) => ((max = n), builder),
      single: one,
      maybeSingle: one,
      then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) =>
        Promise.resolve().then(run).then(ok, no),
    };
    return builder;
  };
  return {
    tables,
    rpcs,
    client: {
      from,
      rpc: async (name: string, args: Row) => (rpcs.push([name, args]), { data: null, error: null }),
    },
  };
}
