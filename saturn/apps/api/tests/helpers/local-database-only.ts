/**
 * Runs once before any test. The database tests delete and create whole
 * businesses, so they may only ever meet a database on this computer (or the
 * CI job's own service). A live address stops the run before it starts.
 */
export default function localDatabaseOnly(): void {
  if (process.env.RUN_DB_TESTS !== "1") return;
  // Opt-in tests against a Supabase test project have their own guard.
  const url = process.env.DATABASE_URL;
  if (!url) return;
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "[::1]", "postgres"].includes(host)) {
    throw new Error("RUN_DB_TESTS=1 only runs against a local database; DATABASE_URL points somewhere else.");
  }
}
