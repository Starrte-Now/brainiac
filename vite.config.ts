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
    // Temporarily off for the 0.3.0 upgrade; each is taken up in its own commit.
    options: { ...cloudflare.options, typeCheck: false },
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
      // A catch that has nothing to do says why beside it: `} catch {} // a reader holds it`.
      "no-empty": ["error", { allowEmptyCatch: true }],
      // `cause` is the name where `error` is already taken, such as a component's error state.
      "unicorn/catch-error-name": ["error", { ignore: ["^cause$"] }],
      // Separators go where they help reading (a 3_000 ms timeout) and codes stay as published (-32603,
      // 0xedb88320), so only numbers written with a separator are checked.
      "unicorn/numeric-separators-style": [
        "error",
        { onlyIfContainsSeparator: true, number: { minimumDigits: 0, groupLength: 3 } },
      ],
      // Vitest's expect takes a message second: expect(hits, query).not.toEqual([]).
      "vitest/valid-expect": ["error", { maxArgs: 2 }],
      // Effect's and Alchemy's modules are namespaces by design: `import * as Effect from "effect/Effect"`.
      "import/no-namespace": ["error", { ignore: ["effect/*", "alchemy", "alchemy/*", "@alchemy.run/*"] }],
      // An executor that hands resolve on says it discards the result: (resolve) => void queue.push(resolve).
      "no-promise-executor-return": ["error", { allowVoid: true }],
      // Spreading a string to its code points is meant: control characters, a 200-character cap, MRZ digits.
      "typescript/no-misused-spread": ["error", { allow: ["string"] }],
      // Tests also assert through helpers named expect… (expectConverged) and checks.test's scanned.
      "vitest/expect-expect": [
        "error",
        { assertFunctionNames: ["expect", "expectTypeOf", "assert", "assertType", "expect*", "scanned"] },
      ],

      // Temporarily off for the 0.3.0 upgrade; each is taken up in its own commit.
      "typescript/no-meaningless-void-operator": "off",

      // Off for this repo, each with why.
      // The JSON round trips are on purpose: they make a value what storage and the wire hold (undefined
      // dropped, dates as strings) before comparing or handing it on. structuredClone would keep both.
      "unicorn/prefer-structured-clone": "off",
      // Review, Drift, Questions, Requirements and the overview read Date.now() while they render, to judge
      // deadlines and expiry as of now. Moving the clock into state changes when they update.
      "react/purity": "off",
      // Effects that reset or load state when their input changes (a file, a secret, the tour's target).
      // Moving that into render or a key changes when the UI updates; each needs its own look.
      "react/set-state-in-effect": "off",
      // Its extra dependencies are deliberate re-run triggers (attempt, now, cursor, online), and its missing
      // ones are the two mount-only effects react/exhaustive-deps already covers.
      "react/exhaustive-effect-dependencies": "off",
      // React 19's automatic JSX runtime needs no React in scope.
      "react/react-in-jsx-scope": "off",
      // fast-check and KaTeX are used through their default export, as their docs do (fc.property). Named
      // imports would only trade one style for another, and import/no-namespace rules out a namespace import.
      "import/no-named-as-default-member": "off",
      // Side-effect imports are the point: stylesheets, fonts, vite-plus/test/config, fake-indexeddb/auto.
      "import/no-unassigned-import": "off",
      // then() callbacks here end a chain with a side effect (set state, register a font) and have nothing to
      // return.
      "promise/always-return": "off",
      // Effects return a cleanup only when they set something up, and `return void x()` ends a handler early;
      // both are React's and the DOM's shape, not a missed value.
      "typescript/consistent-return": "off",
      // Copy writes plain apostrophes and quotes in JSX text (29 of 31 findings are an apostrophe). Escaping
      // each as &apos; makes copy hard to read, and Oxlint's version takes no option to allow them.
      "react/no-unescaped-entities": "off",
      // Property and table tests assert per generated case, and what they assert depends on the case (a set
      // checks the value, a delete checks it is gone).
      "vitest/no-conditional-expect": "off",
      // Module mocks are typed where tests use them, through vi.mocked(api); the factory's vi.fn() has
      // nothing to add.
      "vitest/require-mock-type-parameters": "off",
      // Most findings are role="status" on a p or div, the usual live region; <output> is a form element with
      // its own display and no matching CSS, and the row, table and dialog roles sit on virtualised or custom
      // layouts.
      "jsx-a11y/prefer-tag-over-role": "off",
      // String() here turns parsed, untyped values (front-matter fields, request bodies in test fakes, an
      // agent's JSON) into text on purpose. Narrowing each would change what a number or object becomes.
      "typescript/no-base-to-string": "off",
      // instanceof is how the code tells a Uint8Array, an Error subclass or a Response apart; the
      // alternatives (brand fields, tag checks) change behaviour across realms and need each class reworked.
      "@nkzw/no-instanceof": "off",
      // filter then map reads as the two steps it is, over small arrays; one-pass rewrites trade that for no
      // measured gain.
      "quality/no-array-filter-map": "off",
      // as unknown as X sits where a value crosses a boundary the types can't see (a canvas context, a DO
      // stub's mapped type, test fakes); removing it means a parse step at each.
      "quality/no-chained-type-assertions": "off",
      // Explicit annotations such as Record<string, Case> on case tables and Record<string, unknown> on
      // front-matter are the intended contract; dropping them changes inferred types across callers.
      "quality/no-known-value-widening": "off",
      // Parameters typed object take JSON bodies and test payloads that are posted as they are; naming each
      // shape is typing work, not a lint fix.
      "quality/no-object-parameters": "off",
      // Functions returning unknown read untrusted JSON and front-matter for a caller that narrows it;
      // parsing at each would add schemas.
      "quality/no-unknown-returns": "off",
      // Record<string, unknown> is a note's front-matter: typed per note type at runtime by the record's
      // manifest, not at compile time.
      "quality/no-unsafe-dictionary-type": "off",
      // Reflect.get reads a key off a value typed unknown or object without a cast (deepEqual, package
      // exports, test probes); the rule's alternative is a parse step at each.
      "quality/no-reflect-get": "off",
      // any reaches these calls from JSON.parse and untyped libraries; typing each source is its own change.
      "typescript/no-unsafe-argument": "off",
      // Same any sources as no-unsafe-argument (JSON.parse, untyped libraries).
      "typescript/no-unsafe-assignment": "off",
      // Calls on any from untyped libraries and test doubles.
      "typescript/no-unsafe-call": "off",
      // Member reads on any from JSON.parse and untyped libraries.
      "typescript/no-unsafe-member-access": "off",
      // Returns of any from JSON.parse and untyped libraries.
      "typescript/no-unsafe-return": "off",
      // Assertions narrow parsed JSON and RPC answers the types can't follow; replacing each with a parse is
      // its own change.
      "typescript/no-unsafe-type-assertion": "off",
      // x! marks a value the code knows is there (an index just checked, a map entry just set); each
      // replacement must choose between throwing and skipping.
      "typescript/no-non-null-assertion": "off",
      // The code writes one-statement guards on one line (if (!pixels) return undefined;). Braces everywhere
      // would add about 5,600 lines across 292 files and move next-line disables off their targets: a
      // house-style call for maintainers.
      curly: "off",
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
          // Upstream lints with this rule; its file-wide disables in WordDocument.tsx and OfficePages.tsx name it.
          "react/no-array-index-key": "error",
        },
      },
      {
        // Programs whose console is their output or their log: the CLI, the Worker (Workers Logs), scripts, evals,
        // and the Bun runners tests spawn.
        files: ["apps/cli/**", "apps/worker/**", "evals/**", "scripts/**", "**/test/bun.ts"],
        rules: {
          "no-console": "off",
        },
      },
      {
        // Tests sort to compare lists as sets, with the expected side written in the default order.
        files: ["**/*.test.{ts,tsx}", "**/test/**"],
        rules: {
          "typescript/require-array-sort-compare": "off",
        },
      },
      {
        // No React here: `use` is a Playwright fixture's or a resource's callback, not React's hook.
        files: ["apps/worker/**", "scripts/**"],
        rules: {
          "react/rules-of-hooks": "off",
        },
      },
      {
        // Temporarily off for the 0.3.0 upgrade; taken up in its own commit.
        files: ["apps/web/src/components/Onboarding.tsx"],
        rules: {
          "react/refs": "off",
        },
      },
    ],
  },
});
