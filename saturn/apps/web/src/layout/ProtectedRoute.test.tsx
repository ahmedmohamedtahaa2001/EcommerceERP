import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProtectedRoute } from "./ProtectedRoute";

vi.mock("../lib/auth/store", () => ({
  getToken: () => "token",
  useSession: () => ({ session: null, isLoading: false, isUnreachable: true, retry: vi.fn() }),
}));

afterEach(() => {
  vi.clearAllMocks();
});

describe("ProtectedRoute", () => {
  it("offers a retry instead of sending a signed-in person to login when the server is unreachable", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route path="/login" element={<p>login page</p>} />
            <Route
              path="/"
              element={
                <ProtectedRoute>
                  <p>console</p>
                </ProtectedRoute>
              }
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Can't reach SATURN right now");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText("login page")).not.toBeInTheDocument();
  });
});
