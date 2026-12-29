import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../../components/ui";
import * as products from "../../lib/api/products";
import type { ProductShopifyEdit } from "../../lib/api/products";
import { I18nContext } from "../../lib/i18n";
import { ShopifyEditNotice, useSavedToast } from "./ShopifyEditNotice";

vi.mock("../../lib/api/products", () => ({ getProductShopifyEdit: vi.fn(), sendProductToShopify: vi.fn() }));
const getEdit = vi.mocked(products.getProductShopifyEdit);
const send = vi.mocked(products.sendProductToShopify);

const refused: ProductShopifyEdit = {
  status: "failed", code: "push-rejected", reason: "Shopify refused the product: Title is too long", since: "2026-12-28T10:00:00Z",
};

function SaveButton() {
  const showSaved = useSavedToast("p1");
  return <button onClick={() => void showSaved("Saved!")}>save</button>;
}

function show(locale: "ar" | "en" = "en", canWrite = true) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nContext.Provider value={{ locale, setLocale: () => undefined }}>
        <ToastProvider>
          <ShopifyEditNotice productId="p1" canWrite={canWrite} />
          <SaveButton />
        </ToastProvider>
      </I18nContext.Provider>
    </QueryClientProvider>,
  );
}

describe("Shopify edit notice", () => {
  beforeEach(() => vi.resetAllMocks());

  it("shows nothing, and a plain success after a save, when Shopify has the change", async () => {
    getEdit.mockResolvedValue({ edit: null });
    show();
    fireEvent.click(screen.getByText("save"));
    expect(await screen.findByText("Saved!")).toBeInTheDocument();
    expect(screen.queryByText("Send again")).toBeNull();
  });

  it("says why the change didn't reach Shopify, in the user's language, with Shopify's own words", async () => {
    getEdit.mockResolvedValue({ edit: refused });
    show("ar");
    expect(await screen.findByText(/رفض Shopify هذا التعديل/)).toBeInTheDocument();
    expect(screen.getByText(refused.reason!)).toBeInTheDocument();
  });

  it("never says 'saved' alone when Shopify did not get the change", async () => {
    getEdit.mockResolvedValue({ edit: { ...refused, code: "variant-without-sku" } });
    show();
    fireEvent.click(await screen.findByText("save"));
    await waitFor(() => expect(screen.getAllByText(/A variant has no SKU/).length).toBeGreaterThan(1));
    expect(screen.queryByText("Saved!")).toBeNull();
  });

  it("sends again on request, and disappears once Shopify confirms", async () => {
    getEdit.mockResolvedValueOnce({ edit: refused }).mockResolvedValue({ edit: null });
    send.mockResolvedValue({ status: "success", error: null });
    show();
    fireEvent.click(await screen.findByText("Send again"));
    expect(await screen.findByText("Shopify confirmed the product")).toBeInTheDocument();
    expect(send).toHaveBeenCalledWith("p1");
    await waitFor(() => expect(screen.queryByText("Send again")).toBeNull());
  });

  it("offers no button to someone who can't edit products", async () => {
    getEdit.mockResolvedValue({ edit: { ...refused, code: "something-new" } });
    show("en", false);
    expect(await screen.findByText("It could not be sent to Shopify.")).toBeInTheDocument();
    expect(screen.queryByText("Send again")).toBeNull();
  });
});
