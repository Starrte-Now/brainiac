import { ask, jsonPost } from "./ask.ts";
import { refresh } from "./record.ts";

export async function updateFile(path: string, body: object) {
  // Today moves on before this is answered, so it has to reach the record even if the person leaves the page at once.
  const answer = await ask(path, { ...jsonPost(body), keepalive: true });
  // The answer is what the person waits for. The lists catch up behind it.
  void refresh();
  return answer;
}
