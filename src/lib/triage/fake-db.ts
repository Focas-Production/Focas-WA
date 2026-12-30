// Minimal in-memory stand-in for the supabase-js query builder, just
// enough for the triage tests: select / insert / update / upsert with
// eq / neq / is filters and single / maybeSingle terminals. Test-only.

type Row = Record<string, unknown>
type Filter = (r: Row) => boolean

export interface FakeDb {
  tables: Record<string, Row[]>
  /** Called before every insert; return an error to simulate failures. */
  onInsert?: (table: string, row: Row) => { code: string; message: string } | null
  /** Called for each row an update would change; return an error to refuse it. */
  onUpdate?: (table: string, row: Row, patch: Row) => { code: string; message: string } | null
  /** Throw on any access to this table (simulates DB outage). */
  failTable?: string
  from: (table: string) => Builder
}

class Builder implements PromiseLike<{ data: unknown; error: unknown }> {
  private filters: Filter[] = []
  private op: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select'
  private payload: Row | null = null
  private returning = false
  private orders: { col: string; asc: boolean }[] = []
  private max: number | null = null
  constructor(
    private db: FakeDb,
    private table: string,
  ) {
    if (db.failTable === table) throw new Error(`db down: ${table}`)
  }
  private rows(): Row[] {
    return (this.db.tables[this.table] ??= [])
  }
  select() {
    if (this.op !== 'select') this.returning = true
    return this
  }
  insert(row: Row) {
    this.op = 'insert'
    this.payload = row
    return this
  }
  update(patch: Row) {
    this.op = 'update'
    this.payload = patch
    return this
  }
  upsert(row: Row) {
    this.op = 'upsert'
    this.payload = row
    return this
  }
  delete() {
    this.op = 'delete'
    return this
  }
  eq(col: string, v: unknown) {
    this.filters.push((r) => r[col] === v)
    return this
  }
  neq(col: string, v: unknown) {
    this.filters.push((r) => r[col] !== v)
    return this
  }
  is(col: string, v: unknown) {
    this.filters.push((r) => (r[col] ?? null) === v)
    return this
  }
  in(col: string, vs: unknown[]) {
    this.filters.push((r) => vs.includes(r[col]))
    return this
  }
  /** Only the "%suffix" form. Generates `phone_normalized` like the DB does. */
  like(col: string, pattern: string) {
    const value = (r: Row) =>
      col === 'phone_normalized' ? String(r.phone ?? '').replace(/\D/g, '') : String(r[col] ?? '')
    this.filters.push((r) => value(r).endsWith(pattern.replace(/^%/, '')))
    return this
  }
  /** Only `is.null` and `neq."value"`, separated by commas. */
  or(expression: string) {
    const parts = expression.split(',').map((part) => part.match(/^(\w+)\.(is\.null|neq\."(.*)")$/)!)
    this.filters.push((r) =>
      parts.some(([, col, op, v]) => (op === 'is.null' ? r[col] == null : r[col] != null && r[col] !== v)),
    )
    return this
  }
  gte(col: string, v: unknown) {
    this.filters.push((r) => String(r[col]) >= String(v))
    return this
  }
  order(col: string, opts: { ascending?: boolean } = {}) {
    this.orders.push({ col, asc: opts.ascending !== false })
    return this
  }
  limit(n: number) {
    this.max = n
    return this
  }
  private run(): { data: Row[]; error: { code: string; message: string } | null } {
    const match = (r: Row) => this.filters.every((f) => f(r))
    if (this.op === 'insert') {
      const err = this.db.onInsert?.(this.table, this.payload!) ?? null
      if (err) return { data: [], error: err }
      const row: Row = {
        id: `${this.table}-${this.rows().length + 1}`,
        status: 'open',
        message_count: 1,
        alert_sent_at: null,
        alert_error: null,
        ...this.payload,
      }
      this.rows().push(row)
      return { data: [row], error: null }
    }
    if (this.op === 'update') {
      const hit = this.rows().filter(match)
      for (const row of hit) {
        const err = this.db.onUpdate?.(this.table, row, this.payload!) ?? null
        if (err) return { data: [], error: err }
      }
      hit.forEach((r) => Object.assign(r, this.payload))
      return { data: hit, error: null }
    }
    if (this.op === 'delete') {
      const keep = this.rows().filter((r) => !match(r))
      const removed = this.rows().length - keep.length
      this.db.tables[this.table] = keep
      return { data: Array(removed).fill({}), error: null }
    }
    if (this.op === 'upsert') {
      const existing = this.rows().find((r) => r.account_id === this.payload!.account_id)
      if (existing) Object.assign(existing, this.payload)
      else this.rows().push({ ...this.payload })
      return { data: [], error: null }
    }
    let out = this.rows().filter(match)
    if (this.orders.length) {
      out = [...out].sort((a, b) => {
        for (const o of this.orders) {
          const x = String(a[o.col] ?? '')
          const y = String(b[o.col] ?? '')
          if (x !== y) return (x < y ? -1 : 1) * (o.asc ? 1 : -1)
        }
        return 0
      })
    }
    if (this.max != null) out = out.slice(0, this.max)
    return { data: out, error: null }
  }
  maybeSingle() {
    const { data, error } = this.run()
    return Promise.resolve({ data: data[0] ? { ...data[0] } : null, error })
  }
  single() {
    const { data, error } = this.run()
    if (error) return Promise.resolve({ data: null, error })
    if (data.length !== 1) {
      return Promise.resolve({ data: null, error: { code: 'PGRST116', message: 'not single' } })
    }
    return Promise.resolve({ data: { ...data[0] }, error: null })
  }
  then<T1, T2>(
    ok?: ((v: { data: unknown; error: unknown }) => T1 | PromiseLike<T1>) | null,
    fail?: ((e: unknown) => T2 | PromiseLike<T2>) | null,
  ) {
    const { data, error } = this.run()
    const out = this.op === 'select' || this.returning ? data : null
    return Promise.resolve({ data: out, error }).then(ok, fail)
  }
}

export function createFakeDb(tables: Record<string, Row[]> = {}): FakeDb {
  const db: FakeDb = {
    tables,
    from: (table: string) => new Builder(db, table),
  }
  return db
}
