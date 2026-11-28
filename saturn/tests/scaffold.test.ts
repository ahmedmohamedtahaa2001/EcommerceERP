import { describe, expect, it } from "vitest";

import * as contracts from "@saturn/contracts";
import * as db from "@saturn/db";
import * as domain from "@saturn/domain";
import * as events from "@saturn/events";
import * as integrations from "@saturn/integrations";
import * as shared from "@saturn/shared";

describe("workspace packages", () => {
  it.each([
    ["@saturn/contracts", contracts],
    ["@saturn/db", db],
    ["@saturn/domain", domain],
    ["@saturn/events", events],
    ["@saturn/integrations", integrations],
    ["@saturn/shared", shared],
  ])("%s resolves through the workspace", (_name, module) => {
    expect(module).toBeTypeOf("object");
  });
});
