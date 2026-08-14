import assert from "node:assert/strict";
import { once } from "node:events";
import net from "node:net";
import test from "node:test";
import { AmiClient, type AmiStatus } from "../src/ami.js";

test("uses Easybell's exact PhoneSuite-compatible Login", async () => {
  let received = "";
  const server = net.createServer((socket) => {
    socket.on("data", (chunk) => {
      received += chunk.toString("utf8");
      if (!received.includes("\r\n\r\n")) return;
      socket.write(
        "Asterisk Call Manager/5.0\r\n" +
          "Response: Success\r\n" +
          "ActionID: connector-login\r\n" +
          "Message: Authentication accepted\r\n\r\n",
      );
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");

  const client = new AmiClient({
    host: "127.0.0.1",
    port: address.port,
    username: "test-user",
    secret: "test-secret",
    tls: false,
    connectTimeoutMs: 1_000,
    pingIntervalMs: 60_000,
  });

  try {
    const authenticated = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("authentication timed out")), 2_000);
      client.on("status", (status: AmiStatus) => {
        if (!status.authenticated) return;
        clearTimeout(timer);
        resolve();
      });
    });
    client.start();
    await authenticated;

    const login = received.slice(0, received.indexOf("\r\n\r\n") + 4);
    assert.equal(
      login,
      "Action: Login\r\n" +
        "ActionID: connector-login\r\n" +
        "UserName: test-user\r\n" +
        "Secret: test-secret\r\n\r\n",
    );
    assert(!login.includes("Username:"));
    assert(!login.includes("Events:"));
  } finally {
    client.stop();
    server.close();
    await once(server, "close");
  }
});
