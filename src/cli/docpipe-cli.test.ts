import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const extractPrimaryCommandPassthroughArgsMock = vi.hoisted(() => vi.fn());
const resolveBundledSkillScriptPathMock = vi.hoisted(() => vi.fn(() => "/tmp/docpipe"));
const runBundledSkillScriptMock = vi.hoisted(() => vi.fn(() => 0));
const captureDocpipeDocumentIngestToMemoryMock = vi.hoisted(() =>
  vi.fn(async () => ({ captured: true, targetPaths: [] })),
);

vi.mock("./bundled-skill-cli.js", () => ({
  extractPrimaryCommandPassthroughArgs: extractPrimaryCommandPassthroughArgsMock,
  resolveBundledSkillScriptPath: resolveBundledSkillScriptPathMock,
  runBundledSkillScript: runBundledSkillScriptMock,
}));

vi.mock("../memory-lifecycle/document-ingest-capture.js", () => ({
  captureDocpipeDocumentIngestToMemory: captureDocpipeDocumentIngestToMemoryMock,
}));

describe("runDocpipeCliFromArgv", () => {
  let runDocpipeCliFromArgv: typeof import("./docpipe-cli.js").runDocpipeCliFromArgv;

  beforeEach(async () => {
    vi.resetModules();
    ({ runDocpipeCliFromArgv } = await import("./docpipe-cli.js"));
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("captures successful ingest runs into memory", async () => {
    extractPrimaryCommandPassthroughArgsMock.mockReturnValue([
      "ingest",
      "paper.pdf",
      "--run-dir",
      "/tmp/work/paper",
      "--backend",
      "mineru",
    ]);

    await expect(
      runDocpipeCliFromArgv(["node", "openclaw", "docpipe", "ingest", "paper.pdf"], {
        env: {
          OPENCLAW_WORKSPACE_DIR: "/tmp/workspace",
          OPENCLAW_SESSION_KEY: "agent:main:main",
        },
      }),
    ).resolves.toBe(true);

    expect(runBundledSkillScriptMock).toHaveBeenCalledWith(
      "/tmp/docpipe",
      ["ingest", "paper.pdf", "--run-dir", "/tmp/work/paper", "--backend", "mineru"],
      expect.objectContaining({
        env: expect.objectContaining({
          OPENCLAW_WORKSPACE_DIR: "/tmp/workspace",
        }),
      }),
    );
    expect(captureDocpipeDocumentIngestToMemoryMock).toHaveBeenCalledWith({
      sourcePath: "paper.pdf",
      runDir: "/tmp/work/paper",
      backend: "mineru",
      dryRun: false,
      env: {
        OPENCLAW_WORKSPACE_DIR: "/tmp/workspace",
        OPENCLAW_SESSION_KEY: "agent:main:main",
      },
    });
  });

  it("does not attempt memory capture for non-ingest commands", async () => {
    extractPrimaryCommandPassthroughArgsMock.mockReturnValue(["doctor"]);

    await expect(runDocpipeCliFromArgv(["node", "openclaw", "docpipe", "doctor"])).resolves.toBe(
      true,
    );

    expect(captureDocpipeDocumentIngestToMemoryMock).not.toHaveBeenCalled();
  });
});
