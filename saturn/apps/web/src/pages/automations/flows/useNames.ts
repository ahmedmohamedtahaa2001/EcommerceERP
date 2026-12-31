import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { listCallers } from "../../../lib/api/call-queue";
import { listOffers } from "../../../lib/api/flows";
import { listOrderTags } from "../../../lib/api/order-tags";
import type { Names } from "./words";

/** Tags, offers and people a flow can point at. */
export function useNames() {
  const tags = useQuery({ queryKey: ["order-tags"], queryFn: listOrderTags });
  const offers = useQuery({ queryKey: ["flow-offers"], queryFn: listOffers });
  const people = useQuery({ queryKey: ["callers"], queryFn: listCallers });
  const names = useMemo<Names>(() => ({
    tags: new Map((tags.data?.tags ?? []).map((x) => [x.id, x.name])),
    offers: new Map((offers.data?.offers ?? []).map((x) => [x.id, x.name])),
    people: new Map((people.data?.callers ?? []).map((x) => [x.userId, x.name ?? "—"])),
  }), [tags.data, offers.data, people.data]);
  return { names, tags: tags.data?.tags ?? [], offers: offers.data?.offers ?? [], people: people.data?.callers ?? [] };
}
