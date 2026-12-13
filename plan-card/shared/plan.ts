import { z } from "zod";

export const planStateSchema = z.enum(["done", "active", "todo"]);

export const planCardSchema = z.object({
  title: z.string().nullable(),
  entries: z.array(
    z.object({
      text: z.string(),
      state: planStateSchema,
    }),
  ),
  phase: z.enum(["streaming", "complete"]),
});

export const planTextSchema = z.object({ text: z.string() });

export type PlanCardData = z.output<typeof planCardSchema>;
export type PlanEntry = PlanCardData["entries"][number];

const STEPS_TOOL_NAME = /^update[\s_-]?steps$/i;

/** Antigravity (agy) exposes its plan through an `update_steps` tool call. */
export function isStepsToolName(name: unknown): boolean {
  return typeof name === "string" && STEPS_TOOL_NAME.test(name.trim());
}

/** Generic ACP hosts (e.g. agy over --acp) report the plan as name "other". */
export function looksLikeStepsInput(input: unknown): boolean {
  const steps = (input as { steps?: unknown } | null | undefined)?.steps;
  if (!Array.isArray(steps) || steps.length === 0) return false;
  return steps.some((raw) => {
    const step = (raw ?? {}) as { title?: unknown; content?: unknown; status?: unknown };
    return (
      typeof step.status === "string" &&
      (typeof step.title === "string" || typeof step.content === "string")
    );
  });
}

export function stepsToCardData(
  input: unknown,
  phase: PlanCardData["phase"],
): PlanCardData | null {
  const steps = (input as { steps?: unknown } | null | undefined)?.steps;
  if (!Array.isArray(steps) || steps.length === 0) return null;

  const entries: PlanEntry[] = [];
  for (const raw of steps) {
    const step = (raw ?? {}) as { title?: unknown; content?: unknown; status?: unknown };
    const text =
      typeof step.title === "string"
        ? step.title.trim()
        : typeof step.content === "string"
          ? step.content.trim()
          : "";
    if (text.length === 0) continue;
    const status = typeof step.status === "string" ? step.status.toLowerCase() : "";
    const state: PlanEntry["state"] = /^(done|completed|complete|success)$/.test(status)
      ? "done"
      : /^(in[_-]?progress|active|running|current)$/.test(status)
        ? "active"
        : "todo";
    entries.push({ text, state });
  }
  if (entries.length === 0) return null;
  return { title: "计划", entries, phase };
}

const CHECKLIST_LINE = /^\s*[-*+]\s+\[([ xX])\]\s+(.+?)\s*$/;
const TITLE_LINE = /^[#>*\s]*[*_]*(待办|计划|进度|todo|plan|progress)/i;

export interface ExtractedPlan {
  before: string;
  after: string;
  title: string | null;
  entries: PlanEntry[];
}

function cleanText(raw: string): string {
  return raw
    .replace(/\*\*（?进行中）?\*\*|（进行中）|\*\*in progress\*\*/gi, "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Reads an `update_steps` tool-call timeline item into card data. */
export function planFromTimelineItem(item: unknown): PlanCardData | null {
  const record = item as {
    type?: unknown;
    name?: unknown;
    detail?: { input?: unknown };
    metadata?: { input?: unknown };
    input?: unknown;
  };
  if (record?.type !== "tool_call") return null;
  const input = record.detail?.input ?? record.metadata?.input ?? record.input;
  if (!isStepsToolName(record.name) && !looksLikeStepsInput(input)) return null;
  return stepsToCardData(input, "complete");
}

/**
 * Finds the last checklist block (two or more GFM task-list lines) near the
 * end of an assistant reply and splits the message around it.
 */
export function extractPlan(text: string): ExtractedPlan | null {
  const lines = text.split("\n");
  let best: Array<{ index: number; match: RegExpExecArray }> | null = null;
  let run: Array<{ index: number; match: RegExpExecArray }> = [];

  for (let index = 0; index < lines.length; index += 1) {
    const match = CHECKLIST_LINE.exec(lines[index]);
    if (match) {
      run.push({ index, match });
    } else if (run.length > 0) {
      best = run;
      run = [];
    }
  }
  if (run.length > 0) best = run;
  if (best === null || best.length < 2) return null;

  const start = best[0].index;
  const end = best[best.length - 1].index;
  if (lines.length - 1 - end > 12) return null;

  const entries: PlanEntry[] = best.map(({ match }) => {
    const body = cleanText(match[2]);
    if (match[1].toLowerCase() === "x") return { text: body, state: "done" };
    if (/进行中|in progress/i.test(match[2])) return { text: body, state: "active" };
    return { text: body, state: "todo" };
  });

  let title: string | null = null;
  let beforeEnd = start;
  for (let index = start - 1; index >= 0 && index >= start - 2; index -= 1) {
    const candidate = lines[index].trim();
    if (candidate.length === 0) continue;
    if (candidate.length <= 30 && TITLE_LINE.test(candidate)) {
      title = cleanText(candidate.replace(/^[#>\s]+/, ""));
      beforeEnd = index;
    }
    break;
  }

  return {
    before: lines.slice(0, beforeEnd).join("\n").trim(),
    after: lines.slice(end + 1).join("\n").trim(),
    title,
    entries,
  };
}