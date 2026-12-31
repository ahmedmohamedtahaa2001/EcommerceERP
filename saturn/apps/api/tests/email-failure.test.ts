import { createServer, type Socket } from "node:net";

import { SmtpSender } from "../src/contexts/automation/notifications/service";
import { describe, expect, it } from "vitest";

import { emailFailure } from "../src/contexts/integration/connections/messaging";

describe("how an email failed", () => {
  it.each([
    ["the server said no", { responseCode: 550, code: "EENVELOPE", command: "RCPT TO" }, "refused"],
    ["the server said later", { responseCode: 451 }, "temporary"],
    ["the password is wrong", { responseCode: 535, code: "EAUTH", command: "AUTH PLAIN" }, "account"],
    ["nobody answered the call", { code: "ESOCKET", originalCode: "ECONNREFUSED", command: "CONN" }, "temporary"],
    ["the name is unknown", { code: "EDNS", command: "CONN" }, "temporary"],
    ["no greeting came", { code: "ETIMEDOUT", timeoutType: "GREETING_TIMEOUT", command: "CONN" }, "temporary"],
    ["silence later on", { code: "ETIMEDOUT", timeoutType: "SOCKET_TIMEOUT", command: "CONN" }, "uncertain"],
    ["the line broke, nobody knows when", { code: "ECONNECTION", command: "CONN" }, "uncertain"],
    ["it was handed over and the answer got lost", { code: "ECONNECTION", command: "DATA" }, "uncertain"],
    ["anything else", new Error("?"), "uncertain"],
  ])("%s", (_name, error, failure) => expect(emailFailure(error)).toBe(failure));
});

describe("a mail server that takes the message and then goes silent", () => {
  /** Only on this machine: speaks just enough SMTP. */
  const server = (onMessage: (s: Socket) => void) => new Promise<{ port: number; close: () => void }>((ready) => {
    const srv = createServer((s) => {
      let inside = false;
      s.on("error", () => undefined);
      s.write("220 test\r\n");
      s.on("data", (d) => {
        const said = d.toString();
        if (inside) { if (said.includes("\r\n.\r\n")) onMessage(s); return; }
        for (const line of said.split("\r\n").filter(Boolean)) {
          if (line === "DATA") { inside = true; s.write("354 go\r\n"); } else s.write("250 ok\r\n");
        }
      });
    });
    srv.listen(0, "127.0.0.1", () => ready({ port: (srv.address() as { port: number }).port, close: () => srv.close() }));
  });
  const send = (port: number) => new SmtpSender({ host: "127.0.0.1", port, from: "a@test.invalid" }).send({ tenantId: "t", to: "b@test.invalid", body: "x" });

  it("is not a clear failure; one nobody reached is", async () => {
    const gone = await server((s) => s.destroy());
    await expect(send(gone.port)).rejects.toMatchObject({ failure: "uncertain" });
    gone.close();
    await expect(send(gone.port)).rejects.toMatchObject({ failure: "temporary" });
    const fine = await server((s) => s.write("250 taken\r\n"));
    await expect(send(fine.port)).resolves.toBeUndefined();
    fine.close();
  });
});
