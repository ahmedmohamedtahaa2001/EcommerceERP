import { useNavigate } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";

import { Button, useToast } from "../../components/ui";
import { openConversation } from "../../lib/api/conversations";
import { problemMessage } from "../../lib/api/problem-message";
import { useCan } from "../../lib/auth/use-can";
import { useT } from "../../lib/i18n";

/** From a customer or an order to the conversation with them. Nothing is sent. */
export function OpenChatButton({ by }: { by: { customerId: string } | { orderId: string } }) {
  const t = useT();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const canWrite = useCan("customers:write");
  const open = useMutation({
    mutationFn: () => openConversation(by),
    onSuccess: (r) => navigate(`/inbox?view=all&c=${r.id}`),
    onError: (e) => showToast("error", problemMessage(e, t("inbox.error"))),
  });
  return canWrite ? <Button variant="outlined" loading={open.isPending} onClick={() => open.mutate()}>{t("inbox.openChat")}</Button> : null;
}
