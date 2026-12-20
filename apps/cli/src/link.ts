import type { ServerMessage } from "@kipi/core";

import type { Connect } from "./daemon.ts";

const RETRY_MS = [1_000, 30_000] as const;

export function mustBeEncrypted(url: URL): void {
  if (url.protocol === "wss:" || url.protocol === "https:") return;
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return;
  throw new Error(`${url.origin} isn't https: Kipi sends its token only over an encrypted connection.`);
}

export function socketLink(server: string, token: string | undefined): Connect {
  const url = new URL("/sync", server.replace(/^http/, "ws"));
  if (token) mustBeEncrypted(url);
  return (on) => {
    let socket: WebSocket | undefined;
    let stopped = false;
    let delay: number = RETRY_MS[0];
    const open = () => {
      socket = new WebSocket(url, token ? { headers: { authorization: `Bearer ${token}` } } : undefined);
      socket.addEventListener("open", () => {
        delay = RETRY_MS[0];
        on.open();
      });
      socket.addEventListener("message", (event) => {
        let message: unknown;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return console.error("Not a message from the record:", String(event.data).slice(0, 200));
        }
        if (typeof message === "object" && message !== null && "type" in message)
          on.message(message as ServerMessage);
      });
      socket.addEventListener("close", (event) => {
        on.close(event.code);
        if (stopped) return;
        setTimeout(open, delay);
        delay = Math.min(delay * 2, RETRY_MS[1]);
      });
    };
    open();
    return {
      send: (message) => {
        if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
      },
      close: () => {
        stopped = true;
        socket?.close();
      },
    };
  };
}
