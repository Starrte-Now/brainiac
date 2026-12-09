import "vite-plus/test/config";
import cloudflare from "@cloudflare/oxlint-config/vite-plus";
import { defineConfig } from "vite-plus";

// Reference repos (`.repos/`) and generated state are read by agents, never linted, formatted or tested.
// Fixture notes are kept the way people write them, which is what the core tests check we never reformat.
// TanStack Router writes the route tree on every build, in its own format.
const IGNORED = [
  ".repos/**",
  ".alchemy/**",
  "**/node_modules/**",
  "**/dist/**",
  "pnpm-lock.yaml",
  "fixtures/**",
  "**/routeTree.gen.ts",
];

export default defineConfig({
  test: {
    environment: "node",
    // Browser tests run in Chromium from apps/web's own config (`vp run test:browser`), never in node.
    exclude: [...IGNORED, "**/*.browser.test.{ts,tsx}"],
    allowOnly: !process.env.CI,
    // Flaky tests are fixed, not retried.
    retry: 0,
  },
  staged: {
    // In order, so lint reads the formatted file.
    "*": ["vp fmt --no-error-on-unmatched-pattern", "vp lint --no-error-on-unmatched-pattern"],
  },
  fmt: {
    ignorePatterns: IGNORED,
    printWidth: 110,
  },
  lint: {
    extends: [cloudflare],
    // Oxlint reads env and ignorePatterns from the root config only, so the preset's are restated here.
    env: cloudflare.env,
    ignorePatterns: [...cloudflare.ignorePatterns, ...IGNORED],
    plugins: ["eslint", "oxc", "typescript", "unicorn"],
    jsPlugins: ["./oxlint-plugin-brainiac/index.ts"],
    categories: { correctness: "error", suspicious: "warn" },
    rules: {
      "brainiac/no-cross-app-import": "error",
      "brainiac/no-em-dash-copy": "error",
      "brainiac/no-polling-loop-in-tests": "error",
      "brainiac/no-real-time-in-tests": "error",
      "brainiac/no-test-timeout-or-retry": "error",
      "brainiac/no-unreasoned-skip": "error",

      // Temporarily off while the preset is adopted; each is enabled or explained in its own commit.
      "@nkzw/no-instanceof": "off",
      "@nkzw/require-use-effect-arguments": "off",
      curly: "off",
      "import/consistent-type-specifier-style": "off",
      "import/default": "off",
      "import/no-named-as-default-member": "off",
      "import/no-namespace": "off",
      "import/no-unassigned-import": "off",
      "jsx-a11y/anchor-has-content": "off",
      "jsx-a11y/control-has-associated-label": "off",
      "jsx-a11y/interactive-supports-focus": "off",
      "jsx-a11y/media-has-caption": "off",
      "jsx-a11y/no-autofocus": "off",
      "jsx-a11y/no-noninteractive-element-interactions": "off",
      "jsx-a11y/no-static-element-interactions": "off",
      "jsx-a11y/prefer-tag-over-role": "off",
      "no-console": "off",
      "no-empty": "off",
      "no-promise-executor-return": "off",
      "no-prototype-builtins": "off",
      "promise/always-return": "off",
      "quality/no-array-filter-map": "off",
      "quality/no-chained-type-assertions": "off",
      "quality/no-conditional-empty-object-spread": "off",
      "quality/no-known-value-widening": "off",
      "quality/no-object-parameters": "off",
      "quality/no-reflect-get": "off",
      "quality/no-unknown-returns": "off",
      "quality/no-unsafe-dictionary-type": "off",
      "react/exhaustive-deps": "off",
      "react/exhaustive-effect-dependencies": "off",
      "react/no-unescaped-entities": "off",
      "react/no-unknown-property": "off",
      "react/purity": "off",
      "react/react-in-jsx-scope": "off",
      "react/refs": "off",
      "react/rules-of-hooks": "off",
      "react/set-state-in-effect": "off",
      "react/static-components": "off",
      "typescript/array-type": "off",
      "typescript/await-thenable": "off",
      "typescript/consistent-return": "off",
      "typescript/no-base-to-string": "off",
      "typescript/no-implied-eval": "off",
      "typescript/no-misused-promises": "off",
      "typescript/no-misused-spread": "off",
      "typescript/no-non-null-assertion": "off",
      "typescript/no-unnecessary-boolean-literal-compare": "off",
      "typescript/no-unnecessary-template-expression": "off",
      "typescript/no-unnecessary-type-arguments": "off",
      "typescript/no-unnecessary-type-assertion": "off",
      "typescript/no-unnecessary-type-conversion": "off",
      "typescript/no-unnecessary-type-parameters": "off",
      "typescript/no-unsafe-argument": "off",
      "typescript/no-unsafe-assignment": "off",
      "typescript/no-unsafe-call": "off",
      "typescript/no-unsafe-member-access": "off",
      "typescript/no-unsafe-return": "off",
      "typescript/no-unsafe-type-assertion": "off",
      "typescript/only-throw-error": "off",
      "typescript/require-array-sort-compare": "off",
      "typescript/restrict-template-expressions": "off",
      "typescript/switch-exhaustiveness-check": "off",
      "typescript/unbound-method": "off",
      "typescript/use-unknown-in-catch-callback-variable": "off",
      "unicorn/catch-error-name": "off",
      // Was a warning before the preset made it an error.
      "unicorn/consistent-function-scoping": "warn",
      "unicorn/no-hex-escape": "off",
      "unicorn/numeric-separators-style": "off",
      "unicorn/prefer-array-flat-map": "off",
      "unicorn/prefer-array-index-of": "off",
      "unicorn/prefer-at": "off",
      "unicorn/prefer-native-coercion-functions": "off",
      "unicorn/prefer-number-properties": "off",
      "unicorn/prefer-set-has": "off",
      "unicorn/prefer-string-raw": "off",
      "unicorn/prefer-string-replace-all": "off",
      "unicorn/prefer-structured-clone": "off",
      "unicorn/prefer-top-level-await": "off",
      "unicorn/text-encoding-identifier-case": "off",
      "vitest/expect-expect": "off",
      "vitest/no-conditional-expect": "off",
      "vitest/require-mock-type-parameters": "off",
      "vitest/require-to-throw-message": "off",
      "vitest/valid-expect": "off",
    },
    overrides: [
      {
        // Copied from T3 Code and kept as upstream wrote it, so taking their fixes stays a plain diff.
        files: ["packages/render/src/office/**"],
        rules: {
          "eslint/no-shadow": "off",
          "unicorn/consistent-function-scoping": "off",
          "unicorn/no-array-sort": "off",
          "object-shorthand": "off",
          // Upstream lints with this rule; its file-wide disables in WordDocument.tsx and OfficePages.tsx name it.
          "react/no-array-index-key": "error",
        },
      },
      {
        // The preset re-enables this for TypeScript files; temporarily off with the rules above.
        files: ["**/*.{ts,tsx,mts,cts}"],
        rules: {
          "typescript/only-throw-error": "off",
        },
      },
    ],
  },
});
