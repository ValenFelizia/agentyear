import { lookupModelRate } from "../pricing/pricing.js";
import type { PersonaResult, RecapReport } from "./types.js";

/** Built-in tools of the supported agents, lowercased, plus aggregate's canonical names. */
const PUBLIC_TOOL_NAMES: ReadonlySet<string> = new Set([
  "shell",
  "read",
  "edit",
  "write",
  "search",
  "list",
  "agent",
  "task",
  "bash",
  "bashoutput",
  "killshell",
  "killbash",
  "multiedit",
  "glob",
  "grep",
  "ls",
  "notebookedit",
  "notebookread",
  "todowrite",
  "todoread",
  "webfetch",
  "websearch",
  "exitplanmode",
  "enterplanmode",
  "skill",
  "slashcommand",
  "askuserquestion",
  "toolsearch",
  "taskoutput",
  "taskstop",
  "exec",
  "exec_command",
  "write_stdin",
  "local_shell",
  "apply_patch",
  "update_plan",
  "view_image",
  "web_search",
  "spawn_agent",
  "patch",
  "codesearch",
  "question",
  "lsp",
  "batch",
  "read_file",
  "write_file",
  "edit_file",
  "list_dir",
  "list_directory",
  "search_files",
  "view_file",
  "view_file_outline",
  "view_code_item",
  "find_by_name",
  "grep_search",
  "codebase_search",
  "run_command",
  "command_status",
  "send_command_input",
  "read_terminal",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "read_url_content",
  "search_web",
  "browser_subagent",
  "generate_image",
]);

function isPublicModel(model: string): boolean {
  return model === "unknown" || lookupModelRate(model) !== null;
}

function isPublicTool(name: string): boolean {
  return PUBLIC_TOOL_NAMES.has(name.toLowerCase());
}

function personaModels(persona: PersonaResult | null): string[] {
  return persona?.evidence.kind === "agent-models"
    ? persona.evidence.models.map((m) => m.model)
    : [];
}

/** Every model label in the report, in a fixed traversal order. */
function modelLabels(report: RecapReport): string[] {
  return [
    ...report.models.map((m) => m.model),
    ...(report.topModel ? [report.topModel.model] : []),
    ...(report.longestSession ? [report.longestSession.primaryModel] : []),
    ...(report.longestStretch ? [report.longestStretch.primaryModel] : []),
    ...report.topUnpricedModels,
    ...personaModels(report.persona),
    ...personaModels(report.alternatePersona),
  ];
}

/** Model and tool labels agentyear does not recognize, in order of first appearance. */
export function listPrivateNames(report: RecapReport): string[] {
  const names = [
    ...modelLabels(report).filter((m) => !isPublicModel(m)),
    ...report.topTools.map((t) => t.name).filter((t) => !isPublicTool(t)),
  ];
  return [...new Set(names)];
}

function aliasMap(labels: readonly string[], isPublic: (label: string) => boolean, kind: string) {
  const aliases = new Map<string, string>();
  for (const label of labels) {
    if (!isPublic(label) && !aliases.has(label)) {
      aliases.set(label, `Custom ${kind} ${aliases.size + 1}`);
    }
  }
  return aliases;
}

/**
 * Replaces model and tool labels agentyear does not recognize with stable
 * aliases (`Custom model 1`, `Custom tool 1`). Numbers, ordering and every
 * other field stay as they were.
 */
export function hidePrivateNames(report: RecapReport): RecapReport {
  const models = aliasMap(modelLabels(report), isPublicModel, "model");
  const tools = aliasMap(
    report.topTools.map((t) => t.name),
    isPublicTool,
    "tool",
  );
  const model = (name: string): string => models.get(name) ?? name;
  const byLengthDesc = [...models].sort(([a], [b]) => b.length - a.length);

  const persona = <P extends PersonaResult | null>(p: P): P => {
    if (p === null) return p;
    const line = byLengthDesc.reduce((text, [name, alias]) => text.split(name).join(alias), p.line);
    const evidence =
      p.evidence.kind === "agent-models"
        ? { ...p.evidence, models: p.evidence.models.map((m) => ({ ...m, model: model(m.model) })) }
        : p.evidence;
    return { ...p, line, evidence };
  };

  return {
    ...report,
    topUnpricedModels: report.topUnpricedModels.map(model),
    longestSession: report.longestSession && {
      ...report.longestSession,
      primaryModel: model(report.longestSession.primaryModel),
    },
    longestStretch: report.longestStretch && {
      ...report.longestStretch,
      primaryModel: model(report.longestStretch.primaryModel),
    },
    topTools: report.topTools.map((t) => ({ ...t, name: tools.get(t.name) ?? t.name })),
    topModel: report.topModel && { ...report.topModel, model: model(report.topModel.model) },
    models: report.models.map((m) => ({ ...m, model: model(m.model) })),
    persona: persona(report.persona),
    alternatePersona: persona(report.alternatePersona),
  };
}
