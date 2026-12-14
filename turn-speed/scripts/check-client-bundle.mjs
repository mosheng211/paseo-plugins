import { build } from "esbuild";
import path from "node:path";

const root = process.argv[2];
const result = await build({
  entryPoints: [path.join(root, "index.client.tsx")],
  absWorkingDir: root,
  bundle: true,
  format: "cjs",
  jsx: "automatic",
  platform: "neutral",
  target: "es2020",
  mainFields: ["module", "main"],
  supported: { "async-await": false },
  external: [
    "@getpaseo/plugin",
    "@getpaseo/plugin/client",
    "@getpaseo/plugin/client/ui",
    "@getpaseo/plugin/client/react-native",
    "@tanstack/react-query",
    "react",
    "react/jsx-runtime",
    "react-native",
    "zod",
  ],
  logLevel: "silent",
  write: false,
});
let out = result.outputFiles[0].text;
out = out.replaceAll("get: () => from[key]", "value: from[key]");
const problems = [];
const patterns = [
  [/=\s*class\s*\{/, "anonymous class expression (Hermes rejects)"],
  [/\bimport\s*\(/, "dynamic import()"],
  [/import\.meta/, "import.meta"],
  [/\(\?<[=!]/, "regex lookbehind"],
  [/\bstatic\s*\{/, "static class block"],
];
for (const [pattern, message] of patterns) {
  const match = out.match(pattern);
  if (match) {
    const line = out.slice(0, match.index).split("\n").length;
    problems.push(`line ${line}: ${message}`);
  }
}
if (problems.length > 0) {
  console.error("client bundle check FAILED:");
  for (const p of problems) console.error(" -", p);
  process.exit(1);
}
console.log(`client bundle check OK (${out.split("\n").length} lines)`);
