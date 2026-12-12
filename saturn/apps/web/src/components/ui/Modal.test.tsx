import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { Modal } from "./Modal";

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        open
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="Edit">
        <input aria-label="name" />
      </Modal>
    </>
  );
}

function renderInRoot() {
  const root = document.createElement("div");
  root.id = "root";
  document.body.appendChild(root);
  render(<Harness />, { container: root });
  return root;
}

afterEach(() => {
  document.getElementById("root")?.remove();
});

describe("Modal", () => {
  it("makes the app behind it inert while open and restores focus on close", async () => {
    const root = renderInRoot();
    const user = userEvent.setup();
    const opener = screen.getByRole("button", { name: "open" });

    await user.click(opener);
    expect(screen.getByRole("dialog", { name: "Edit" })).toBeInTheDocument();
    expect(root).toHaveAttribute("inert");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(root).not.toHaveAttribute("inert");
    expect(opener).toHaveFocus();
  });
});
