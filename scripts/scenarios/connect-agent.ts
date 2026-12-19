import type { Scenario } from "./scenario.ts";

export default {
  next: "/",
  agent: { level: "write", hold: "0" },
  steps: [
    {
      name: "agent setup stays reachable after onboarding is dismissed",
      run: async (page) => {
        await page.getByRole("button", { name: "Hide getting started" }).click();
        await page.getByRole("button", { name: "Getting started", exact: true }).waitFor();
        await page
          .locator(".deleted-link")
          .and(page.getByRole("link", { name: "Connect an agent", exact: true }))
          .click();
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
        const overview = new URL("/", page.url()).href;
        const account = page.url();
        await page.goto(overview);
        await page.getByRole("button", { name: "Getting started", exact: true }).click();
        await page.getByText("Waiting for a successful read.").waitFor();
        const result = await agent.call("describe", {});
        if (!result.ok) throw new Error(result.error);
        await page.getByRole("button", { name: "Check activity" }).click();
        await page.getByRole("button", { name: "Connect an agent (done)" }).waitFor();
        await page.goto(account);
        await page.getByRole("link", { name: "Reload connections and permissions" }).click();
        await page.getByRole("button", { name: "Disconnect", exact: true }).waitFor();
        await page.getByRole("link", { name: "Connection permissions and recent activity" }).click();
        await page.getByRole("heading", { name: "What your connections did" }).waitFor();
      },
    },
    {
      name: "preview, narrow, widen with a passkey and revoke the agent’s access",
      run: async (page, { agent }) => {
        for (const [title, file, body] of [
          ["HiddenCanary", "other", "Private project"],
          ["BusKoi", "bus", "[Other](other.md)"],
        ] as const) {
          const result = await agent.call("create", {
            type: "Project",
            fields: { title },
            path: "facts/projects/" + file + ".md",
            body,
          });
          if (
            !result.ok ||
            !result.value ||
            typeof result.value !== "object" ||
            !("id" in result.value) ||
            typeof result.value.id !== "string"
          )
            throw new Error(JSON.stringify(result));
          await agent.waitForIndex(result.value.id, 1);
        }
        const choose = page.getByRole("button", { name: "Choose notes" });
        const save = async () => {
          const saved = page.waitForEvent("load");
          await page.getByRole("button", { name: "Save access" }).click();
          await saved;
        };
        await choose.click();
        await page.getByLabel("Selected notes only").check();
        await page.getByLabel(/BusKoi/).check();
        await page.getByLabel(/Software Engineering Intern/).check();
        await page.getByText("Preview included and excluded notes").click();
        await page.getByText("Included · facts/roles/acme-intern-2025.md").waitFor();
        await page
          .getByText(/Excluded · applications\/tum/)
          .first()
          .waitFor();
        await save();
        const read = async () => {
          const answer = await agent.call("query", {});
          if (!answer.ok) throw new Error(answer.error);
          return JSON.stringify(answer.value);
        };
        const narrow = await read();
        if (
          !narrow.includes("acme-intern") ||
          !narrow.includes("BusKoi") ||
          narrow.includes("HiddenCanary") ||
          narrow.includes("applications/")
        )
          throw new Error("Remote MCP ignored selection");
        const search = await agent.call("search", { text: "HiddenCanary" });
        if (!search.ok || JSON.stringify(search.value).includes("Private project"))
          throw new Error("Search returned excluded material");
        await choose.click();
        await page.getByText(/2 included · /).waitFor();
        await page.getByLabel("Selected notes only").uncheck();
        await save();
        if (!(await read()).includes("applications/")) throw new Error("Widening did not restore access");
        page.once("dialog", (dialog) => dialog.accept());
        await page.getByRole("button", { name: "Disconnect", exact: true }).click();
        await page.getByRole("button", { name: "Allow again" }).waitFor();
        if ((await agent.call("query", {})).ok) throw new Error("Disconnected agent still reads");
      },
    },
  ],
} satisfies Scenario;
