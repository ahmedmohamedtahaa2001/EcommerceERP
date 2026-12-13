import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { ROLE_WORKSPACES } from "../../lib/workspace/role-workspace";
import { WorkHome } from "./WorkHome";

vi.mock("../../lib/auth/store", () => ({
  useSession: () => ({
    session: { token: "t", user: { role: "support", permissions: ["customers:read", "products:read"] } },
    isLoading: false,
  }),
}));

describe("WorkHome", () => {
  it("shows the role's daily screens as tiles, in order, only where allowed", () => {
    render(
      <MemoryRouter>
        <WorkHome greeting="Hi" workspace={ROLE_WORKSPACES.support} />
      </MemoryRouter>,
    );
    const tiles = within(screen.getByRole("list")).getAllByRole("link");
    // Support's focus is /support, /customers, /orders, /returns, /delivery;
    // without orders:read only Customers is allowed.
    expect(tiles.map((a) => a.getAttribute("href"))).toEqual(["/customers"]);
  });
});
