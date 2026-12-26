import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node22",
  outDir: "dist",
  clean: true,
  // @gc/shared ships TypeScript source, so bundle it into the server build.
  noExternal: ["@gc/shared"],
});
