import { cp, mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { starterColors } from "../config.mjs";
import {
  ensureExists,
  frameworkRoot,
  isEmptyOrMissing,
  optionValue,
} from "./context.mjs";

function starterLogoSvg() {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" role="img" aria-label="Documentation logo">',
    '<rect width="96" height="96" rx="20" fill="#84a59d"/>',
    '<path d="M48 20 20 74h14l5-11h18l5 11h14L48 20Zm0 25 5 10H43l5-10Z" fill="#faf8f8"/>',
    "</svg>",
  ].join("");
}

function starterConfig(title, logoFileName = "logo.svg") {
  return (
    JSON.stringify(
      {
        siteTitle: title,
        siteDescription: "Static documentation for people and agents.",
        language: "en",
        outputDirectory: "dist",
        framework: { name: "Aurelius", version: "1.2.2" },
        brand: {
          title: "Documentation",
          kicker: "knowledge base",
          name: title,
          logoSource: "assets/" + logoFileName,
          logoAlt: "Documentation logo",
        },
        navigation: {
          primary: ["home", "getting-started"],
          sections: [
            { label: "Overview", items: ["home"] },
            { label: "Guides", items: ["getting-started"] },
          ],
        },
        colors: starterColors,
      },
      null,
      2,
    ) + "\n"
  );
}

async function automaticallyDetectedLogo() {
  const supportedExtensions = [".svg", ".png", ".jpeg", ".jpg"];
  let files;
  try {
    files = await readdir(process.cwd(), { withFileTypes: true });
  } catch {
    return null;
  }
  const byLowerCaseName = new Map(
    files
      .filter((entry) => entry.isFile())
      .map((entry) => [entry.name.toLowerCase(), entry.name]),
  );
  for (const extension of supportedExtensions) {
    const fileName = byLowerCaseName.get("logo" + extension);
    if (fileName) return path.join(process.cwd(), fileName);
  }
  return null;
}

function starterHome(title) {
  return [
    "---",
    "id: home",
    "title: " + title,
    "description: A versioned knowledge base for people and agents.",
    "type: overview",
    "status: draft",
    "visibility: public",
    "tags: documentation, overview",
    "related: getting-started",
    "source_refs:",
    "diagram: starter-overview",
    "---",
    "",
    "## Start here",
    "",
    "This site starts with a home page, a contribution guide, and a diagram. Replace the example content with facts about your product and keep verifiable claims close to their technical sources.",
    "",
    "{{diagram:starter-overview}}",
    "",
    "## For agents",
    "",
    "After a build, agents can start with `llms.txt` and `api/manifest.json`; people can navigate this page and the relationships between documents.",
    "",
  ].join("\n");
}

function starterGettingStarted() {
  return [
    "---",
    "id: getting-started",
    "title: Maintain this documentation",
    "description: A short path from technical sources to readable, discoverable pages.",
    "type: guide",
    "status: draft",
    "visibility: public",
    "tags: onboarding, writing",
    "related: home",
    "source_refs:",
    "---",
    "",
    "## Edit the source",
    "",
    "Create or update Markdown files in `content/`, using a stable `id` and `source_refs` to trace technical facts.",
    "",
    "## Validate before publishing",
    "",
    "Run `aurelius check --site .` to verify relationships, anchors, assets, and diagrams. Then run `aurelius build --site .` to update `dist/`.",
    "",
    "## Use the included skills",
    "",
    "The initialized project includes `.agents/skills/` at its root with the Aurelius authoring and documentation-migration workflows. When the site lives in `docs/`, this directory is one level above it. Keep these files with the project so people and agents can use the same instructions as the installed Aurelius version.",
    "",
    "## Navigate the contracts",
    "",
    "Publication provides HTML for people plus Markdown and JSON for agents. Use [the home page](doc:home) as the starting point.",
    "",
  ].join("\n");
}

function starterOverviewDiagram() {
  return JSON.stringify(
    {
      id: "starter-overview",
      kind: "architecture",
      title: "From source to documentation",
      description: "Markdown and technical sources pass through Aurelius validation and become an editorial experience with reading contracts for agents.",
      zones: [
        { label: "SOURCE", x: 40, y: 48, width: 320, height: 320 },
        { label: "PUBLICATION", x: 400, y: 48, width: 744, height: 320 },
      ],
      nodes: [
        { id: "markdown", kind: "input", tag: "CONTENT", label: "Markdown", detail: "versioned notes", x: 80, y: 112, width: 128, height: 104 },
        { id: "sources", kind: "input", tag: "SOURCES", label: "References", detail: "traceable facts", x: 80, y: 240, width: 128, height: 104 },
        { id: "build", kind: "focal", tag: "BUILD", label: "Aurelius", detail: "validates and projects", x: 448, y: 164, width: 176, height: 104 },
        { id: "site", kind: "backend", tag: "SITE", label: "Human reading", detail: "accessible HTML", x: 680, y: 96, width: 176, height: 104 },
        { id: "api", kind: "store", tag: "API", label: "Agent reading", detail: "JSON and llms.txt", x: 680, y: 232, width: 176, height: 104 },
      ],
      edges: [
        { id: "compile", from: "markdown", to: "build", label: "COMPILA" },
        { id: "ground", from: "sources", to: "build", label: "SUPPORTS", tone: "accent" },
        { id: "render", from: "build", to: "site", label: "RENDERS" },
        { id: "index", from: "build", to: "api", label: "INDEXES", tone: "link" },
      ],
    },
    null,
    2,
  ) + "\n";
}

export async function initializeDocumentation(targetArgument) {
  if (!targetArgument || targetArgument.startsWith("-")) {
    throw new Error("Specify a directory: aurelius init path/to/docs");
  }

  const targetDirectory = path.resolve(process.cwd(), targetArgument);
  const projectDirectory = targetDirectory === path.resolve(process.cwd())
    ? targetDirectory
    : path.dirname(targetDirectory);
  if (!(await isEmptyOrMissing(targetDirectory))) {
    throw new Error(
      "Target directory must be empty: " + targetDirectory,
    );
  }

  const title = optionValue("--title") || "New documentation";
  const suppliedLogo = optionValue("--logo");
  const detectedLogo = suppliedLogo ? null : await automaticallyDetectedLogo();
  const selectedLogo = suppliedLogo
    ? path.resolve(process.cwd(), suppliedLogo)
    : detectedLogo;
  let logoFileName = "logo.svg";
  if (selectedLogo) {
    const logoPath = selectedLogo;
    const extension = path.extname(logoPath).toLowerCase();
    if (![".svg", ".png", ".jpeg", ".jpg"].includes(extension)) {
      throw new Error("--logo only accepts .svg, .png, .jpeg, or .jpg files.");
    }
    await ensureExists(logoPath, "Missing logo: " + logoPath);
    logoFileName = "logo" + extension;
  }
  const skillsSource = path.join(frameworkRoot, ".agents", "skills");
  await ensureExists(skillsSource, "Portable Aurelius skills are missing from the installed package.");
  await Promise.all([
    mkdir(path.join(targetDirectory, "assets"), { recursive: true }),
    mkdir(path.join(targetDirectory, "content"), { recursive: true }),
    mkdir(path.join(targetDirectory, "diagrams"), { recursive: true }),
    mkdir(path.join(projectDirectory, ".agents"), { recursive: true }),
  ]);
  await Promise.all([
    selectedLogo
      ? cp(selectedLogo, path.join(targetDirectory, "assets", logoFileName))
      : writeFile(path.join(targetDirectory, "assets", logoFileName), starterLogoSvg()),
    writeFile(
      path.join(targetDirectory, "content", "home.md"),
      starterHome(title),
    ),
    writeFile(
      path.join(targetDirectory, "content", "getting-started.md"),
      starterGettingStarted(),
    ),
    writeFile(
      path.join(targetDirectory, "diagrams", "starter-overview.json"),
      starterOverviewDiagram(),
    ),
    writeFile(
      path.join(targetDirectory, "site.config.json"),
      starterConfig(title, logoFileName),
    ),
    cp(skillsSource, path.join(projectDirectory, ".agents", "skills"), { recursive: true }),
  ]);

  console.log("Aurelius site created in " + targetDirectory);
  console.log("Aurelius skills copied to " + path.join(projectDirectory, ".agents", "skills"));
  if (detectedLogo) console.log("Detected logo: " + detectedLogo);
}
