/**
 * Row count and content checksum of every table, so a restore check proves the data and not only how many rows
 * there are (audit: equal counts with different content passed before).
 *
 * Per table: md5 of each row's text, and the sum of its two 64-bit halves as numeric. Order-independent like the
 * database audit's drill query (md5 over the sorted row md5s), but in constant memory with no sort, so it also works
 * for tables beyond string_agg's 1 GB limit (~33 M rows). A changed, added, removed or duplicated row changes it.
 *
 * Row text depends on session settings, so both sides fix them first (UTC, ISO dates, hex bytea, shortest floats).
 */
import type pg from 'pg';

export interface TableFingerprint {
  rows: number;
  /** "<sum of high halves>:<sum of low halves>" of the rows' md5. */
  sum: string;
}
export type TableFingerprints = Record<string, TableFingerprint>;

type Queryable = Pick<pg.Client, 'query'>;

const SETTINGS: Array<[string, string]> = [
  ['TimeZone', 'UTC'],
  ['DateStyle', 'ISO, YMD'],
  ['IntervalStyle', 'postgres'],
  ['extra_float_digits', '1'],
  ['bytea_output', 'hex'],
];

export async function tableList(c: Queryable): Promise<string[]> {
  const { rows } = await c.query(
    `SELECT format('%I.%I', table_schema, table_name) AS t FROM information_schema.tables
     WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema') AND table_schema NOT LIKE 'pg_toast%'
     ORDER BY 1`,
  );
  return rows.map((r: { t: string }) => r.t);
}

/** Every table's fingerprint, read in the client's current transaction (pass one in a snapshot for a dump). */
export async function tableFingerprints(c: Queryable): Promise<TableFingerprints> {
  for (const [k, v] of SETTINGS) await c.query('SELECT set_config($1, $2, false)', [k, v]);
  const out: TableFingerprints = {};
  for (const t of await tableList(c)) {
    // t is produced by format('%I.%I') above, so it is a safely quoted identifier.
    const r = (
      await c.query(
        `SELECT count(*)::bigint AS n,
                coalesce(sum(('x' || substr(h, 1, 16))::bit(64)::bigint::numeric), 0)::text AS a,
                coalesce(sum(('x' || substr(h, 17, 16))::bit(64)::bigint::numeric), 0)::text AS b
         FROM (SELECT md5(x::text) AS h FROM ${t} x) s`,
      )
    ).rows[0];
    out[t] = { rows: Number(r.n), sum: `${r.a}:${r.b}` };
  }
  return out;
}

/** Tables whose count or content differ, described for a person (no row data). */
export function compareFingerprints(expected: TableFingerprints, actual: TableFingerprints) {
  const names = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
  const different: string[] = [];
  for (const t of names) {
    const e = expected[t];
    const a = actual[t];
    if (!e || !a) different.push(`${t}: ${e ? 'missing from the restored copy' : 'not in the backup'}`);
    else if (e.rows !== a.rows) different.push(`${t}: dumped ${e.rows} rows, restored ${a.rows}`);
    else if (e.sum !== a.sum) different.push(`${t}: same ${e.rows} rows, different content`);
  }
  return { matching: names.length - different.length, different };
}
