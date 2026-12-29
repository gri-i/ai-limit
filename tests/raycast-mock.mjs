import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const RAYCAST_MOCK_URL = "data:text/javascript," + encodeURIComponent(`
export const Color = {
  Red: "raycast-red",
  Orange: "raycast-orange",
  Green: "raycast-green",
  Blue: "raycast-blue",
  SecondaryText: "raycast-secondary",
};

const store = new Map();
export const LocalStorage = {
  async getItem(key) { return store.get(key); },
  async setItem(key, value) { store.set(key, value); },
  async removeItem(key) { store.delete(key); },
  async clear() { store.clear(); },
};
`);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@raycast/api") {
      return { url: RAYCAST_MOCK_URL, shortCircuit: true };
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const base = path.resolve(parentDir, specifier);
      for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
        if (fs.existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});
