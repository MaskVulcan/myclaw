import type { MemoryPromptSectionBuilder } from "openclaw/plugin-sdk/memory-core-host-runtime-core";

export const buildPromptSection: MemoryPromptSectionBuilder = ({
  availableTools,
  citationsMode,
  activeProjectId,
  contextFiles,
}) => {
  const hasMemorySearch = availableTools.has("memory_search");
  const hasMemoryGet = availableTools.has("memory_get");

  if (!hasMemorySearch && !hasMemoryGet) {
    return [];
  }

  let toolGuidance: string;
  if (hasMemorySearch && hasMemoryGet) {
    toolGuidance =
      "Before answering anything about prior work, decisions, dates, people, preferences, or todos: run memory_search on MEMORY.md + memory/*.md; then use memory_get to pull only the needed lines. If low confidence after search, say you checked.";
  } else if (hasMemorySearch) {
    toolGuidance =
      "Before answering anything about prior work, decisions, dates, people, preferences, or todos: run memory_search on MEMORY.md + memory/*.md and answer from the matching results. If low confidence after search, say you checked.";
  } else {
    toolGuidance =
      "Before answering anything about prior work, decisions, dates, people, preferences, or todos that already point to a specific memory file or note: run memory_get to pull only the needed lines. If low confidence after reading them, say you checked.";
  }

  const lines = [
    "## Memory Recall",
    toolGuidance,
    "When memory_search returns a citation or preferredGet range, follow it with memory_get(path, from, lines) for that exact span instead of opening the whole note.",
    "If Project Context indicates an active project, prefer matching project-scoped memory and structured project state before falling back to shared MEMORY.md for blockers, decisions, status, and next steps.",
    "If Project Context includes a session-scoped memory file for the current conversation, prefer that file over shared MEMORY.md for user-specific preferences, defaults, or follow-up notes.",
    "When the current turn establishes durable user-specific preferences, defaults, principles, persona facts, or ongoing goals, update that session-scoped memory file instead of leaving the fact only in chat history.",
  ];
  if (activeProjectId?.trim()) {
    lines.push(
      `Current project binding: ${activeProjectId.trim()}. Search and read that project's scoped memory before broader shared recall.`,
    );
  }
  if (
    Array.isArray(contextFiles) &&
    contextFiles.some((file) => file.path.trim() === "memory/prefetch/current.md")
  ) {
    lines.push(
      "If Project Context includes memory/prefetch/current.md, treat it as a generated recall starter and re-open the cited memory files directly when exact details matter.",
    );
  }
  if (citationsMode === "off") {
    lines.push(
      "Citations are disabled: do not mention file paths or line numbers in replies unless the user explicitly asks.",
    );
  } else {
    lines.push(
      "Citations: include Source: <path#line> when it helps the user verify memory snippets.",
    );
  }
  lines.push("");
  return lines;
};
