import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const execFileUtf8Mock = vi.hoisted(() => vi.fn());
const resolveCalendarScriptPathMock = vi.hoisted(() => vi.fn(() => "/tmp/sc"));
const resolveDocpipeScriptPathMock = vi.hoisted(() => vi.fn(() => "/tmp/docpipe"));
const captureCronRunToMemoryMock = vi.hoisted(() =>
  vi.fn(async () => ({
    captured: true,
    candidateCount: 1,
    targetPaths: ["memory/2026-04-18.md"],
    errorCandidateCount: 0,
  })),
);
const captureDocpipeDocumentIngestToMemoryMock = vi.hoisted(() =>
  vi.fn(async () => ({ captured: false, targetPaths: [] })),
);
const captureLearningObservationToMemoryMock = vi.hoisted(() =>
  vi.fn(async () => ({
    captured: true,
    category: "learning",
    candidateCount: 2,
    targetPaths: [".learnings/LEARNINGS.md", "memory/inbox/2026-04-18/example.md"],
    promotableCandidateCount: 1,
  })),
);
const captureSuccessfulToolResultToMemoryMock = vi.hoisted(() =>
  vi.fn(async () => ({
    captured: true,
    candidateCount: 2,
    targetPaths: ["memory/scopes/projects/apollo.md", "memory/projects/apollo/events.jsonl"],
    narrativeCandidateCount: 1,
    projectEventCandidateCount: 1,
  })),
);
const captureTurnInteractionToMemoryMock = vi.hoisted(() =>
  vi.fn(async () => ({
    captured: true,
    candidateCount: 2,
    targetPaths: ["memory/scopes/users/discord/u123.md", "memory/inbox/2026-04-18/example.md"],
    narrativeCandidateCount: 1,
    learningCandidateCount: 0,
    promotableCandidateCount: 1,
  })),
);

vi.mock("../daemon/exec-file.js", () => ({
  execFileUtf8: execFileUtf8Mock,
}));

vi.mock("../cli/calendar-cli.js", () => ({
  resolveCalendarScriptPath: resolveCalendarScriptPathMock,
}));

vi.mock("../cli/docpipe-cli.js", () => ({
  resolveDocpipeScriptPath: resolveDocpipeScriptPathMock,
}));

vi.mock("../memory-lifecycle/document-ingest-capture.js", () => ({
  captureDocpipeDocumentIngestToMemory: captureDocpipeDocumentIngestToMemoryMock,
}));

vi.mock("../memory-lifecycle/learning-capture.js", () => ({
  captureLearningObservationToMemory: captureLearningObservationToMemoryMock,
}));

vi.mock("../memory-lifecycle/tool-capture.js", () => ({
  captureSuccessfulToolResultToMemory: captureSuccessfulToolResultToMemoryMock,
}));

vi.mock("../memory-lifecycle/turn-capture.js", () => ({
  captureTurnInteractionToMemory: captureTurnInteractionToMemoryMock,
}));

vi.mock("../memory-lifecycle/cron-capture.js", () => ({
  captureCronRunToMemory: captureCronRunToMemoryMock,
}));

describe("skill-backed capabilities", () => {
  let runCapability: typeof import("./registry.js").runCapability;

  beforeEach(async () => {
    vi.resetModules();
    ({ runCapability } = await import("./registry.js"));
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("runs smart-calendar.add through the bundled wrapper with JSON output", async () => {
    execFileUtf8Mock.mockResolvedValue({
      code: 0,
      stdout:
        'bootstrap logs\n{"ok":true,"calendar_home":"/tmp/cal","event":{"id":"evt_20260403_abc123","date":"2026-04-03","time":"15:00","title":"和张总开会","category":"会议","participants":[],"location":"","notes":"","priority":"normal","icon":"🤝"},"conflicts":[]}',
      stderr: "",
    });

    const result = await runCapability({
      id: "smart-calendar.add",
      input: {
        calendarHome: "/tmp/cal",
        text: "明天下午三点和张总开会",
        category: "会议",
      },
    });

    expect(resolveCalendarScriptPathMock).toHaveBeenCalled();
    expect(execFileUtf8Mock).toHaveBeenCalledWith(
      "bash",
      ["/tmp/sc", "add", "--json", "--category", "会议", "明天下午三点和张总开会"],
      expect.objectContaining({
        env: expect.objectContaining({
          SMART_CALENDAR_HOME: "/tmp/cal",
        }),
      }),
    );
    expect(result.output).toMatchObject({
      calendar_home: "/tmp/cal",
      event: expect.objectContaining({
        title: "和张总开会",
      }),
    });
  });

  it("runs document-processing.route through the bundled wrapper and parses trailing JSON", async () => {
    execFileUtf8Mock.mockResolvedValue({
      code: 0,
      stdout: [
        "dependency warning",
        "{",
        '  "lane": "pipeline",',
        '  "available": true,',
        '  "reason": "Transform-oriented document workflows should use the IR pipeline.",',
        '  "backend": "mineru",',
        '  "run_dir": "work/paper",',
        '  "commands": [["docpipe","ingest","paper.pdf","--run-dir","work/paper","--backend","mineru"]],',
        '  "warnings": []',
        "}",
      ].join("\n"),
      stderr: "",
    });

    const result = await runCapability({
      id: "document-processing.route",
      input: {
        source: "paper.pdf",
        task: "translate",
        layoutPreserving: true,
      },
    });

    expect(resolveDocpipeScriptPathMock).toHaveBeenCalled();
    expect(execFileUtf8Mock).toHaveBeenCalledWith(
      "bash",
      ["/tmp/docpipe", "route", "paper.pdf", "--task", "translate", "--layout-preserving"],
      expect.any(Object),
    );
    expect(result.output).toMatchObject({
      lane: "pipeline",
      available: true,
      backend: "mineru",
    });
  });

  it("runs smart-calendar.edit through the bundled wrapper with explicit flags", async () => {
    execFileUtf8Mock.mockResolvedValue({
      code: 0,
      stdout:
        '{"ok":true,"calendar_home":"/tmp/cal","event":{"id":"evt_20260403_abc123","date":"2026-04-03","time":"16:00-17:00","title":"和张总开会","category":"会议","participants":["张总"],"location":"","notes":"","priority":"normal","icon":"🤝"}}',
      stderr: "",
    });

    const result = await runCapability({
      id: "smart-calendar.edit",
      input: {
        calendarHome: "/tmp/cal",
        eventId: "evt_20260403_abc123",
        time: "16:00-17:00",
        withPeople: ["张总"],
      },
    });

    expect(execFileUtf8Mock).toHaveBeenCalledWith(
      "bash",
      [
        "/tmp/sc",
        "edit",
        "evt_20260403_abc123",
        "--json",
        "--time",
        "16:00-17:00",
        "--with",
        "张总",
      ],
      expect.objectContaining({
        env: expect.objectContaining({
          SMART_CALENDAR_HOME: "/tmp/cal",
        }),
      }),
    );
    expect(result.output).toMatchObject({
      event: expect.objectContaining({
        time: "16:00-17:00",
      }),
    });
  });

  it("runs document-processing.docx-compare through the bundled wrapper", async () => {
    execFileUtf8Mock.mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({
        original_paragraphs: 3,
        revised_paragraphs: 3,
        changes: [
          {
            op: "replace",
            original_range: [2, 2],
            revised_range: [2, 2],
            original: ["旧内容"],
            revised: ["新内容"],
          },
        ],
        unified_diff: "@@ -2 +2 @@",
      }),
      stderr: "",
    });

    const result = await runCapability({
      id: "document-processing.docx-compare",
      input: {
        original: "contract.docx",
        revised: "contract.edited.docx",
      },
    });

    expect(execFileUtf8Mock).toHaveBeenCalledWith(
      "bash",
      ["/tmp/docpipe", "docx-compare", "contract.docx", "contract.edited.docx"],
      expect.any(Object),
    );
    expect(result.output).toMatchObject({
      original_paragraphs: 3,
      changes: [expect.objectContaining({ op: "replace" })],
    });
  });

  it("runs smart-calendar.stats through the bundled wrapper", async () => {
    execFileUtf8Mock.mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({
        ok: true,
        calendar_home: "/tmp/cal",
        period_kind: "week",
        scope: "category",
        category: "会议",
        results: [
          {
            category: "会议",
            period: "4.7-4.13",
            total: 2,
            daily_counts: { "2026-04-07": 1, "2026-04-08": 1 },
            avg_per_day: 0.29,
            peak_weekday: "周二",
            peak_count: 1,
            active_days: 2,
            total_days: 7,
          },
        ],
      }),
      stderr: "",
    });

    const result = await runCapability({
      id: "smart-calendar.stats",
      input: {
        calendarHome: "/tmp/cal",
        category: "会议",
        week: true,
      },
    });

    expect(execFileUtf8Mock).toHaveBeenCalledWith(
      "bash",
      ["/tmp/sc", "stats", "会议", "--week", "--json"],
      expect.objectContaining({
        env: expect.objectContaining({
          SMART_CALENDAR_HOME: "/tmp/cal",
        }),
      }),
    );
    expect(result.output).toMatchObject({
      scope: "category",
      results: [expect.objectContaining({ total: 2 })],
    });
  });

  it("runs smart-calendar.people.note through the bundled wrapper", async () => {
    execFileUtf8Mock.mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({
        ok: true,
        calendar_home: "/tmp/cal",
        note_type: "tip",
        note: "会议材料提前一天发",
        person: {
          name: "张总",
          role: "VP",
          personality: [],
          collaboration_tips: ["会议材料提前一天发"],
          contact: "",
          tags: [],
          notes: "",
        },
      }),
      stderr: "",
    });

    const result = await runCapability({
      id: "smart-calendar.people.note",
      input: {
        calendarHome: "/tmp/cal",
        name: "张总",
        note: "会议材料提前一天发",
        asTip: true,
      },
    });

    expect(execFileUtf8Mock).toHaveBeenCalledWith(
      "bash",
      ["/tmp/sc", "people", "note", "张总", "--as-tip", "--json", "会议材料提前一天发"],
      expect.objectContaining({
        env: expect.objectContaining({
          SMART_CALENDAR_HOME: "/tmp/cal",
        }),
      }),
    );
    expect(result.output).toMatchObject({
      note_type: "tip",
      person: expect.objectContaining({
        name: "张总",
      }),
    });
  });

  it("runs document-processing.doctor through the bundled wrapper", async () => {
    execFileUtf8Mock.mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({
        available: ["python", "unstructured"],
        missing: ["mineru"],
        backends: { odl_pdf: false, mineru: false },
        features: { pdf_ingest: true, local_ocr: false },
      }),
      stderr: "",
    });

    const result = await runCapability({
      id: "document-processing.doctor",
      input: {},
    });

    expect(execFileUtf8Mock).toHaveBeenCalledWith(
      "bash",
      ["/tmp/docpipe", "doctor"],
      expect.any(Object),
    );
    expect(result.output).toMatchObject({
      available: ["python", "unstructured"],
      backends: expect.objectContaining({ mineru: false }),
    });
  });

  it("captures document-processing.ingest into memory after a successful run", async () => {
    execFileUtf8Mock.mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({
        run_dir: "/tmp/work/apollo",
      }),
      stderr: "",
    });

    const result = await runCapability({
      id: "document-processing.ingest",
      input: {
        source: "paper.pdf",
        runDir: "/tmp/work/apollo",
        backend: "mineru",
      },
    });

    expect(execFileUtf8Mock).toHaveBeenCalledWith(
      "bash",
      [
        "/tmp/docpipe",
        "ingest",
        "paper.pdf",
        "--run-dir",
        "/tmp/work/apollo",
        "--backend",
        "mineru",
      ],
      expect.any(Object),
    );
    expect(captureDocpipeDocumentIngestToMemoryMock).toHaveBeenCalledWith({
      sourcePath: "paper.pdf",
      runDir: "/tmp/work/apollo",
      backend: "mineru",
      dryRun: false,
    });
    expect(result.output).toMatchObject({
      run_dir: "/tmp/work/apollo",
    });
  });

  it("captures explicit learning memory through the unified lifecycle helper", async () => {
    const result = await runCapability({
      id: "memory.capture-learning",
      input: {
        workspace: "/tmp/ws",
        category: "learning",
        title: "Project Binding",
        text: "Prefer explicit project binding over inference.",
        promotableText:
          "Prefer explicit project binding over project-id inference when staging durable memory.",
      },
    });

    expect(captureLearningObservationToMemoryMock).toHaveBeenCalledWith({
      workspaceDir: "/tmp/ws",
      cfg: expect.any(Object),
      sessionKey: undefined,
      activeProjectId: undefined,
      category: "learning",
      title: "Project Binding",
      text: "Prefer explicit project binding over inference.",
      promotableText:
        "Prefer explicit project binding over project-id inference when staging durable memory.",
      sourceRef: undefined,
      scope: undefined,
      tags: [],
      evidence: [],
      metadata: undefined,
      projectState: undefined,
    });
    expect(result.output).toMatchObject({
      workspaceDir: "/tmp/ws",
      category: "learning",
      candidateCount: 2,
      promotableCandidateCount: 1,
    });
  });

  it("captures completed turns through the unified lifecycle helper", async () => {
    const result = await runCapability({
      id: "memory.capture-turn",
      input: {
        workspace: "/tmp/ws",
        sessionKey: "agent:main:discord:dm:u123",
        userText: "记住：以后默认直接给结论，少解释。",
        assistantText: "我会记住，以后按这个来。",
      },
    });

    expect(captureTurnInteractionToMemoryMock).toHaveBeenCalledWith({
      workspaceDir: "/tmp/ws",
      cfg: expect.any(Object),
      sessionKey: "agent:main:discord:dm:u123",
      activeProjectId: undefined,
      sourceRef: undefined,
      scope: undefined,
      sessionCtx: undefined,
      userText: "记住：以后默认直接给结论，少解释。",
      replyToText: undefined,
      assistantText: "我会记住，以后按这个来。",
    });
    expect(result.output).toMatchObject({
      workspaceDir: "/tmp/ws",
      candidateCount: 2,
      narrativeCandidateCount: 1,
      promotableCandidateCount: 1,
    });
  });

  it("captures durable tool results through the unified lifecycle helper", async () => {
    const result = await runCapability({
      id: "memory.capture-tool-result",
      input: {
        workspace: "/tmp/ws",
        activeProjectId: "apollo",
        toolName: "cron",
        toolParams: {
          action: "add",
          job: {
            name: "Apollo Reminder",
          },
        },
        result: {
          details: {
            id: "cron-1",
          },
        },
      },
    });

    expect(captureSuccessfulToolResultToMemoryMock).toHaveBeenCalledWith({
      workspaceDir: "/tmp/ws",
      cfg: expect.any(Object),
      sessionKey: undefined,
      activeProjectId: "apollo",
      sourceRef: undefined,
      scope: undefined,
      toolName: "cron",
      toolParams: {
        action: "add",
        job: {
          name: "Apollo Reminder",
        },
      },
      result: {
        details: {
          id: "cron-1",
        },
      },
      error: undefined,
      durationMs: undefined,
      runId: undefined,
      toolCallId: undefined,
    });
    expect(result.output).toMatchObject({
      workspaceDir: "/tmp/ws",
      candidateCount: 2,
      narrativeCandidateCount: 1,
      projectEventCandidateCount: 1,
    });
  });

  it("captures cron run memory through the unified lifecycle helper", async () => {
    const result = await runCapability({
      id: "memory.capture-cron-run",
      input: {
        workspace: "/tmp/ws",
        jobId: "daily-digest",
        jobName: "Daily Digest",
        status: "ok",
        summary: "Generated digest with 6 highlights.",
      },
    });

    expect(captureCronRunToMemoryMock).toHaveBeenCalledWith({
      workspaceDir: "/tmp/ws",
      cfg: expect.any(Object),
      sessionKey: undefined,
      activeProjectId: undefined,
      sourceRef: undefined,
      jobId: "daily-digest",
      jobName: "Daily Digest",
      status: "ok",
      summary: "Generated digest with 6 highlights.",
      error: undefined,
      deliveryStatus: undefined,
      durationMs: undefined,
      nextRunAtMs: undefined,
      model: undefined,
      provider: undefined,
      scope: undefined,
      tags: [],
      evidence: [],
      metadata: undefined,
      projectState: undefined,
    });
    expect(result.output).toMatchObject({
      workspaceDir: "/tmp/ws",
      candidateCount: 1,
      errorCandidateCount: 0,
    });
  });
});
