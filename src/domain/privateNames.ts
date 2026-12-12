import { isBundledModelId } from "../pricing/pricing.js";
import { isKnownModelVariant, isNamedModel } from "./modelName.js";
import { hashWorkspacePath } from "./normalize.js";
import { sumTokens } from "./tokens.js";
import type { NormalizedSessionRecord, NormalizedTokens, Note, PersonaResult, RecapReport } from "./types.js";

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
  "taskcreate",
  "taskupdate",
  "tasklist",
  "taskget",
  "monitor",
  "sendmessage",
  "listmcpresourcestool",
  "exec",
  "exec_command",
  "write_stdin",
  "local_shell",
  "apply_patch",
  "update_plan",
  "view_image",
  "web_search",
  "spawn_agent",
  "shell_command",
  "wait",
  "wait_agent",
  "close_agent",
  "list_mcp_resources",
  "patch",
  "codesearch",
  "question",
  "lsp",
  "batch",
  "subagent",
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
  "task_boundary",
  "notify_user",
]);

function isPublicModel(model: string): boolean {
  return !isNamedModel(model) || isBundledModelId(model) || isKnownModelVariant(model);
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

/** Model labels agentyear does not recognize, in order of first appearance. */
export function listPrivateModels(report: RecapReport): string[] {
  return [...new Set(modelLabels(report).filter((m) => !isPublicModel(m)))];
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

  // Only the single-provider Loyalist line names a model, always as `${top} wrote ...`.
  const persona = <P extends PersonaResult | null>(p: P): P => {
    if (p === null || p.evidence.kind !== "agent-models") return p;
    const top = p.evidence.models[0]?.model;
    const prefix = `${top} wrote `;
    const line =
      top !== undefined && models.has(top) && p.line.startsWith(prefix)
        ? `${model(top)} wrote ${p.line.slice(prefix.length)}`
        : p.line;
    const evidence = { ...p.evidence, models: p.evidence.models.map((m) => ({ ...m, model: model(m.model) })) };
    return { ...p, line, evidence };
  };

  // Only the model-loyalty note names a model, always as `... came from ${top}. ...`.
  const note = <N extends Note | null>(n: N): N => {
    if (n === null || n.id !== "model-loyalty") return n;
    const named = [...models].find(([raw]) => n.line.includes(` came from ${raw}. `));
    return named === undefined ? n : { ...n, line: n.line.replace(` came from ${named[0]}. `, () => ` came from ${named[1]}. `) };
  };

  return {
    ...report,
    notes: report.notes.map(note),
    selectedNote: note(report.selectedNote),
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

/** A label that looks like a filesystem path or file URL, which must never leave the machine. */
function isPathLike(label: string): boolean {
  return label.includes("\\") || /^(?:[~/]|\.{1,2}\/|[A-Za-z]:|file:)/i.test(label.trim());
}

/**
 * Masks one record's labels for export from this machine. Path-like model
 * and tool names always become `Private model <hash>`; with `hideAll`, so do
 * names agentyear does not recognize. The hash is the same on every machine,
 * so collections from several machines still combine.
 */
export function maskRecordNames(record: NormalizedSessionRecord, hideAll: boolean): NormalizedSessionRecord {
  const mask = (label: string, isPublic: (label: string) => boolean, kind: string): string =>
    isPathLike(label) || (hideAll && !isPublic(label)) ? `Private ${kind} ${hashWorkspacePath(label) ?? "0"}` : label;
  const model = (label: string): string => mask(label, isPublicModel, "model");
  const models: Record<string, NormalizedTokens> = {};
  for (const [name, tokens] of Object.entries(record.models)) {
    const masked = model(name);
    models[masked] = models[masked] === undefined ? tokens : sumTokens(models[masked], tokens);
  }
  let behavior = record.behavior;
  if (behavior !== null) {
    const toolCalls: Record<string, number> = {};
    for (const [name, count] of Object.entries(behavior.toolCalls)) {
      const masked = mask(name, isPublicTool, "tool");
      toolCalls[masked] = (toolCalls[masked] ?? 0) + count;
    }
    behavior = { ...behavior, toolCalls };
  }
  return { ...record, primaryModel: model(record.primaryModel), models, behavior };
}
