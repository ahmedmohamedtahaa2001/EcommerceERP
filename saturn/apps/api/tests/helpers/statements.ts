/** A made-up approval, so tests can import; the real default is "blocked". */
export const approveStatements = (db: { query(sql: string, values: unknown[]): Promise<unknown> }, org: string) =>
  db.query(
    `insert into courier_statement_approvals (organization_id, carrier, evidence)
     select $1, c, 'automated test: an invented statement format' from unnest(array['bosta', 'posta', 'jt']) c on conflict do nothing`, [org]);
