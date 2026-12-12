import { relative } from "node:path";

/**
 * A source file named by its path inside its module ("orders/routes.ts"),
 * whichever bounded context (`contexts/<name>/`) or `infrastructure/` it sits
 * in, so lists of known files stay valid when modules move between contexts.
 */
export function moduleId(srcDir: string, file: string): string {
  return relative(srcDir, file).replace(/^(?:contexts\/[^/]+|infrastructure)\//, "");
}
