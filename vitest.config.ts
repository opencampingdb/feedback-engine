import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@opencampingdb/feedback": fileURLToPath(new URL("./packages/sdk/src/index.ts", import.meta.url)),
      "@opencampingdb/apply/decide": fileURLToPath(new URL("./packages/apply/src/decide.ts", import.meta.url)),
      "@opencampingdb/apply/contact-checks": fileURLToPath(new URL("./packages/apply/src/contact-checks.ts", import.meta.url)),
      "@opencampingdb/apply/pages": fileURLToPath(new URL("./packages/apply/src/pages.ts", import.meta.url)),
      "@opencampingdb/apply/plausible": fileURLToPath(new URL("./packages/apply/src/plausible.ts", import.meta.url)),
      "@opencampingdb/apply/review": fileURLToPath(new URL("./packages/apply/src/review.ts", import.meta.url)),
      "@opencampingdb/apply/preview": fileURLToPath(new URL("./packages/apply/src/preview.ts", import.meta.url)),
      "@opencampingdb/apply/progress-update": fileURLToPath(new URL("./packages/apply/src/progress-update.ts", import.meta.url)),
      "@opencampingdb/apply/io": fileURLToPath(new URL("./packages/apply/src/io.ts", import.meta.url)),
      "@opencampingdb/apply/proof": fileURLToPath(new URL("./packages/apply/src/proof.ts", import.meta.url)),
      "@opencampingdb/apply/roads": fileURLToPath(new URL("./packages/apply/src/roads.ts", import.meta.url)),
      "@opencampingdb/apply/rules": fileURLToPath(new URL("./packages/apply/src/rules.ts", import.meta.url)),
      "@opencampingdb/apply/serialise": fileURLToPath(new URL("./packages/apply/src/serialise.ts", import.meta.url)),
      "@opencampingdb/apply/source-link": fileURLToPath(new URL("./packages/apply/src/source-link.ts", import.meta.url)),
      "@opencampingdb/apply/trust": fileURLToPath(new URL("./packages/apply/src/trust.ts", import.meta.url)),
    },
  },
  test: {
    include: ["packages/*/test/**/*.test.ts"],
  },
});
