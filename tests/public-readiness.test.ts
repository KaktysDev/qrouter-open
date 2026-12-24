import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const list = (directory: string, extension: string) => readdirSync(join(root, directory))
  .filter((name) => name.endsWith(extension))
  .map((name) => join(directory, name));

const markdown = [
  "README.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "CODE_OF_CONDUCT.md",
  "cli/README.md",
  "sdk/README.md",
  "supabase/migrations/README.md",
  ...list("docs", ".md"),
];

/** GitHub's heading anchors, for the plain headings these files use. */
function anchors(source: string) {
  return new Set([...source.matchAll(/^#{1,6}\s+(.+)$/gm)]
    .map((match) => match[1].trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-")));
}

describe("public repository", () => {
  it("seeds no real accounts in the database setup files", () => {
    for (const path of [...list("supabase", ".sql"), ...list("supabase/migrations", ".sql")]) {
      const statements = read(path).replace(/--.*$/gm, "");
      expect(statements, path).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}/i);
    }
  });

  it("has no broken relative links in the Markdown guides", () => {
    for (const path of markdown) {
      for (const [, link] of read(path).matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^(https?:|mailto:)/.test(link)) continue;
        const [file, anchor] = link.split("#");
        const target = file ? join(dirname(path), file) : path;
        expect(existsSync(join(root, target)), `${path} -> ${link}`).toBe(true);
        if (anchor && target.endsWith(".md")) {
          expect(anchors(read(target)), `${path} -> ${link}`).toContain(anchor);
        }
      }
    }
  });

  it("never tells readers to install the unpublished SDKs from a registry", () => {
    const registryInstall = /\b(?:(?:npm (?:i|install|add)|yarn add|pnpm add)\s+(?:-\S+\s+)*@qrouter\/|pip3? install\s+(?:-\S+\s+)*["']?qrouter(?![\w./-]))/;
    for (const path of [...markdown, "src/app/docs/page.tsx", "src/components/DocsCodeExamples.tsx", "src/components/docs/DocsV2CodeExamples.tsx"]) {
      expect(read(path), path).not.toMatch(registryInstall);
    }
  });

  it("points package metadata at this repository under the MIT licence", () => {
    const repository = "https://github.com/KaktysDev/qrouter-open";
    for (const directory of ["cli", "sdk/typescript"]) {
      const manifest = JSON.parse(read(`${directory}/package.json`));
      expect(manifest.license).toBe("MIT");
      expect(manifest.repository).toMatchObject({ url: `git+${repository}.git`, directory });
    }
    const python = read("sdk/python/pyproject.toml");
    expect(python).toContain('license = { text = "MIT" }');
    expect(python).toContain(`Repository = "${repository}"`);
  });
});
