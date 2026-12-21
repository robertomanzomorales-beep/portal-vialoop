import { cp, mkdir } from "node:fs/promises";

const target = ".next/standalone";
await mkdir(`${target}/.next`, { recursive: true });
await Promise.all([
  cp("public", `${target}/public`, { recursive: true }),
  cp(".next/static", `${target}/.next/static`, { recursive: true }),
]);
