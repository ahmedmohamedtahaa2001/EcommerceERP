import { describe, expect, it } from "vitest";

import { navSectionsFor, NAV_SECTIONS, PLATFORM_NAV_SECTIONS } from "../../layout/nav-model";
import { validateNewStore, type NewStoreValues } from "./store-form";

const complete: NewStoreValues = {
  businessName: "Nile Goods",
  ownerName: "Owner",
  email: "owner@nile.example",
  password: "a-long-password",
  shopDomain: "nile.myshopify.com",
  webhookSecret: "shpss_x",
  clientId: "cid",
  clientSecret: "secret",
};

describe("validateNewStore", () => {
  it("accepts a complete store", () => {
    expect(validateNewStore(complete)).toEqual({});
  });

  it("requires the business, every Shopify field, a valid email and a long password", () => {
    expect(
      validateNewStore({
        ...complete,
        businessName: " ",
        webhookSecret: "",
        clientSecret: "",
        email: "not-an-email",
        password: "short",
      }),
    ).toEqual({
      businessName: "required",
      webhookSecret: "required",
      clientSecret: "required",
      email: "invalid",
      password: "tooShort",
    });
  });
});

describe("navSectionsFor", () => {
  it("gives a platform administrator only the platform menu", () => {
    expect(navSectionsFor(true)).toBe(PLATFORM_NAV_SECTIONS);
    expect(navSectionsFor(false)).toBe(NAV_SECTIONS);
    expect(navSectionsFor(undefined)).toBe(NAV_SECTIONS);
  });
});
