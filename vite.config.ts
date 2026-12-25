import "vite-plus/test/config";
import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import { defineConfig } from "vite-plus";

// TanStack Router writes the route tree on every build, in its own format, and wasm-bindgen writes the PDF reader's.
const IGNORED = [
  ".repos/**",
  ".alchemy/**",
  "**/node_modules/**",
  "**/dist/**",
  "pnpm-lock.yaml",
  "fixtures/**",
  "**/routeTree.gen.ts",
  "apps/reader/engine/**",
];

export default defineConfig({
  test: {
    environment: "node",
    exclude: [...IGNORED, "**/*.browser.test.{ts,tsx}"],
    allowOnly: !process.env.CI,
    retry: 0,
  },
  staged: {
    "*": ["vp fmt --no-error-on-unmatched-pattern", "vp lint --no-error-on-unmatched-pattern"],
  },
  fmt: {
    // oxfmt formats Astro since 0.83. Its reflow puts whitespace between inline elements, which changes the
    // marketing page's spacing, so the page stays as written until someone formats it and checks it.
    ignorePatterns: [...IGNORED, "**/*.astro"],
    printWidth: 110,
  },
  lint: {
    extends: [cloudflare],
    // Oxlint reads env and ignorePatterns from the root config only, so the preset's are restated here.
    env: cloudflare.env,
    ignorePatterns: [...cloudflare.ignorePatterns, ...IGNORED],
    plugins: ["eslint", "oxc", "typescript", "unicorn"],
    jsPlugins: ["./oxlint-plugin-kipi/index.ts"],
    categories: { correctness: "error", suspicious: "warn" },
    rules: {
      "kipi/no-cross-app-import": "error",
      "kipi/no-em-dash-copy": "error",
      "kipi/no-polling-loop-in-tests": "error",
      "kipi/no-real-time-in-tests": "error",
      "kipi/no-reference-repo-import": "error",
      "kipi/no-test-timeout-or-retry": "error",
      "kipi/no-unreasoned-skip": "error",
      "kipi/session-only-record-methods": "error",
      "kipi/sync-transaction": "error",
      "no-empty": ["error", { allowEmptyCatch: true }],
      "unicorn/catch-error-name": ["error", { ignore: ["^cause$"] }],
      "unicorn/numeric-separators-style": [
        "error",
        { onlyIfContainsSeparator: true, number: { minimumDigits: 0, groupLength: 3 } },
      ],
      // Vitest's expect takes a message second: expect(hits, query).not.toEqual([]).
      "vitest/valid-expect": ["error", { maxArgs: 2 }],
      // Effect's and Alchemy's modules are namespaces by design: `import * as Effect from "effect/Effect"`.
      "import/no-namespace": ["error", { ignore: ["effect/*", "alchemy", "alchemy/*", "@alchemy.run/*"] }],
      "no-promise-executor-return": ["error", { allowVoid: true }],
      "typescript/no-misused-spread": ["error", { allow: ["string"] }],
      "vitest/expect-expect": [
        "error",
        { assertFunctionNames: ["expect", "expectTypeOf", "assert", "assertType", "expect*", "scanned"] },
      ],

      "react/exhaustive-effect-dependencies": "error",
      "vitest/no-conditional-expect": "error",
      "typescript/no-base-to-string": "error",
      "typescript/no-unnecessary-condition": "error",
      "eslint/max-depth": "error",
      // React 19's automatic JSX runtime needs no React in scope.
      "react/react-in-jsx-scope": "off",
      "jsx-a11y/prefer-tag-over-role": "off",
      "import/no-named-as-default-member": "off",
      "import/no-unassigned-import": "off",
      "promise/always-return": "off",
      "typescript/consistent-return": "off",
      "react/no-unescaped-entities": "off",
      "vitest/require-mock-type-parameters": "off",
      "@nkzw/no-instanceof": "off",
      "quality/no-array-filter-map": "off",
      curly: "off",
    },
    overrides: [
      {
        files: ["**/*.astro"],
        globals: { Astro: "readonly" },
      },
      {
        // One library for each job, so the app looks and moves like one thing.
        files: ["apps/web/**", "apps/extension/**"],
        rules: {
          "eslint/no-restricted-imports": [
            "error",
            {
              patterns: [
                {
                  group: ["@radix-ui/*", "radix-ui", "@headlessui/*", "@ariakit/*", "react-aria*"],
                  message: "Primitives come from Base UI (@base-ui/react).",
                },
                {
                  group: [
                    "lucide-react",
                    "@heroicons/*",
                    "@tabler/icons-react",
                    "react-icons",
                    "react-icons/*",
                  ],
                  message: "Icons come from Phosphor (@phosphor-icons/react).",
                },
                { group: ["framer-motion", "gsap", "@react-spring/*"], message: "Springs come from motion." },
                { group: ["sonner", "react-hot-toast"], message: "Toasts come from ding." },
              ],
            },
          ],
        },
      },
      {
        files: ["packages/render/src/office/**"],
        rules: {
          "eslint/no-shadow": "off",
          "unicorn/consistent-function-scoping": "off",
          "unicorn/no-array-sort": "off",
          "object-shorthand": "off",
          "jsx-a11y/no-static-element-interactions": "off",
          "jsx-a11y/interactive-supports-focus": "off",
          "typescript/only-throw-error": "off",
          "unicorn/prefer-at": "off",
          "unicorn/prefer-string-replace-all": "off",
          "no-promise-executor-return": "off",
          "typescript/no-unnecessary-type-assertion": "off",
          "quality/no-conditional-empty-object-spread": "off",
          "typescript/array-type": "off",
          "import/consistent-type-specifier-style": "off",
          "typescript/no-non-null-assertion": "off",
          "typescript/no-unnecessary-condition": "off",
          "typescript/no-base-to-string": "off",
          "typescript/no-unsafe-argument": "off",
          "typescript/no-unsafe-assignment": "off",
          "typescript/no-unsafe-call": "off",
          "typescript/no-unsafe-member-access": "off",
          "typescript/no-unsafe-return": "off",
          "typescript/no-unsafe-type-assertion": "off",
          "quality/no-unknown-returns": "off",
          "quality/no-unsafe-dictionary-type": "off",
          "quality/no-reflect-get": "off",
          "quality/no-chained-type-assertions": "off",
          "react/purity": "off",
          "react/set-state-in-effect": "off",
          "react/exhaustive-effect-dependencies": "off",
          "unicorn/prefer-structured-clone": "off",
          "vitest/no-conditional-expect": "off",
          "eslint/max-depth": "off",
          // Upstream lints with this rule; its file-wide disables in WordDocument.tsx and OfficePages.tsx name it.
          "react/no-array-index-key": "error",
        },
      },
      {
        files: [
          "apps/cli/**",
          "apps/worker/**",
          "apps/reader/**",
          "evals/**",
          "scripts/**",
          "**/test/bun.ts",
        ],
        rules: {
          "no-console": "off",
        },
      },
      {
        files: ["**/*.test.{ts,tsx}", "**/test/**"],
        rules: {
          "typescript/no-unnecessary-condition": "off",
        },
      },
      {
        files: ["**/test/**"],
        rules: {
          "typescript/no-non-null-assertion": "off",
          "typescript/no-unsafe-argument": "off",
          "typescript/no-unsafe-assignment": "off",
          "typescript/no-unsafe-member-access": "off",
        },
      },
      {
        // No React here: `use` is a Playwright fixture's or a resource's callback, not React's hook.
        files: ["apps/worker/**", "scripts/**"],
        rules: {
          "react/rules-of-hooks": "off",
        },
      },
    ],
  },
});
