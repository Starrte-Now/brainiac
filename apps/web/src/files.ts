import { ask, jsonPost } from "./ask.ts";
import { refresh } from "./record.ts";

export async function updateFile(path: string, body: object) {
  const answer = await ask(path, jsonPost(body));
  // The answer is what the person waits for. The lists catch up behind it.
  void refresh();
  return answer;
}
