import type { Scenario } from "./scenario.ts";

export default {
  next: "/",
  steps: [
    {
      name: "agent setup stays reachable after onboarding is dismissed",
      run: async (page) => {
        await page.getByRole("button", { name: "Hide getting started" }).click();
        await page.getByRole("link", { name: "Connect an agent", exact: true }).click();
        await page.getByRole("heading", { name: "Connect an agent", exact: true }).waitFor();
        await page.getByText("No remote MCP apps connected yet.", { exact: false }).waitFor();
      },
    },
    {
      name: "the URL and client commands use this site's origin",
      run: async (page) => {
        const origin = new URL(page.url()).origin;
        const url = page.getByRole("textbox", { name: "Remote MCP URL" });
        // The page's script fills the URL once /auth.js, which loads before it, has arrived.
        await page.waitForFunction(`document.getElementById("mcp-url").value !== ""`);
        const mcp = await url.inputValue();
        if (mcp !== `${origin}/mcp`)
          throw new Error(`wrong MCP origin: ${JSON.stringify(mcp)} on ${page.url()}`);
        const claude = new URL((await page.locator("#connect-claude").getAttribute("href")) ?? "");
        if (
          claude.origin + claude.pathname !== "https://claude.ai/customize/connectors" ||
          claude.searchParams.get("modal") !== "add-custom-connector" ||
          claude.searchParams.get("connectorName") !== "Brainiac" ||
          claude.searchParams.get("connectorUrl") !== mcp
        )
          throw new Error("wrong Claude connector link");
        const codex = new URL((await page.locator("#connect-codex").getAttribute("href")) ?? "");
        if (
          codex.protocol !== "codex:" ||
          codex.host !== "new" ||
          !codex.searchParams.get("prompt")?.includes("codex mcp add brainiac --url " + mcp)
        )
          throw new Error("wrong Codex setup prompt");
        await page.getByText("Claude Code", { exact: true }).click();
        if (
          (await page.locator("#claude-command").textContent()) !==
          `claude mcp add --transport http brainiac ${origin}/mcp`
        )
          throw new Error("wrong Claude Code command");
        await page.getByText("Codex", { exact: true }).click();
        if (
          (await page.locator("#codex-command").textContent()) !==
          `codex mcp add brainiac --url ${origin}/mcp\ncodex mcp login brainiac`
        )
          throw new Error("wrong Codex commands");
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        const antigravity = page.getByRole("button", { name: /Antigravity/ });
        await antigravity.click();
        await page.locator("#antigravity-command").waitFor();
        await page.getByRole("status").filter({ hasText: "Command copied" }).waitFor();
        if ((await page.evaluate("navigator.clipboard.readText()")) !== "agy mcp add brainiac " + mcp)
          throw new Error("copied the wrong Antigravity command");
        if (
          (await page.locator("#antigravity-command").textContent()) !== `agy mcp add brainiac ${origin}/mcp`
        )
          throw new Error("wrong Antigravity command");
        const grok = "https://grok.com/connectors";
        await page.context().route(grok, (route) => route.fulfill({ body: "Connectors" }));
        const opened = page.context().waitForEvent("page");
        await page.getByRole("link", { name: /Grok/ }).click();
        const tab = await opened;
        await tab.waitForURL(grok);
        await tab.close();
        await page.getByRole("status").filter({ hasText: "Copied MCP URL" }).waitFor();
        if ((await page.evaluate("navigator.clipboard.readText()")) !== mcp)
          throw new Error("copied the wrong Grok URL");
        await antigravity.click();
        await page.getByRole("status").filter({ hasText: "Command copied" }).waitFor();
        await page.getByRole("button", { name: "Copy MCP URL" }).click();
        await page.getByRole("status").filter({ hasText: "Copied MCP URL" }).waitFor();
        const copied = await page.evaluate<string>("navigator.clipboard.readText()");
        if (copied !== `${origin}/mcp`) throw new Error("copied the wrong URL");
        // Denied clipboard access must leave a usable manual copy path.
        await page.evaluate(`Object.defineProperty(navigator.clipboard, "writeText", {
          value: () => Promise.reject(new Error("clipboard blocked")), configurable: true,
        })`);
        await page.getByRole("button", { name: "Copy MCP URL" }).click();
        await page.getByRole("status").filter({ hasText: "Copy was blocked" }).waitFor();
        const selected = await page.evaluate<boolean>(`(() => {
          const input = document.getElementById("mcp-url");
          return input.selectionStart === 0 && input.selectionEnd === input.value.length;
        })()`);
        if (!selected) throw new Error("manual copy did not select the URL");
        await page.locator("#antigravity-setup summary").click();
        await antigravity.click();
        await page.locator("#antigravity-command").waitFor();
      },
    },
    {
      name: "an agent appears only after using the record",
      run: async (page, { agent }) => {
        const result = await agent.call("describe", {});
        if (!result.ok) throw new Error(result.error);
        await page.getByRole("link", { name: "Reload connections and permissions" }).click();
        await page.getByRole("button", { name: "Disconnect", exact: true }).waitFor();
        await page.getByRole("link", { name: "Connection permissions and recent activity" }).click();
        await page.getByRole("heading", { name: "What your connections did" }).waitFor();
      },
    },
  ],
} satisfies Scenario;
