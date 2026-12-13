import type { PluginClientContext } from "@getpaseo/plugin/client";
import { PlanCard, PlanPopover, PlanText } from "./client/plan-card";
import {
  extractPlan,
  isStepsToolName,
  looksLikeStepsInput,
  planCardSchema,
  planFromTimelineItem,
  planTextSchema,
  stepsToCardData,
  type PlanCardData,
} from "./shared/plan";

const CARD_KIND = "plan-card";
const TEXT_KIND = "plan-card-text";

export default function contribute(client: PluginClientContext) {
  client.addTimelineTransformer({
    id: "plan-card",
    query: { itemType: "assistant_message" },
    transform({ item, phase }) {
      const text = (item as { text?: unknown }).text;
      if (typeof text !== "string" || !text.includes("[")) return undefined;
      const parsed = extractPlan(text);
      if (parsed === null) return undefined;

      const items: Array<{
        type: "plugin";
        id: string;
        kind: string;
        version: 1;
        data: PlanCardData | { text: string };
      }> = [];
      if (parsed.before.length > 0) {
        items.push({
          type: "plugin",
          id: "text-before",
          kind: TEXT_KIND,
          version: 1,
          data: { text: parsed.before },
        });
      }
      items.push({
        type: "plugin",
        id: "card",
        kind: CARD_KIND,
        version: 1,
        data: {
          title: parsed.title,
          entries: parsed.entries,
          phase: phase === "streaming" ? "streaming" : "complete",
        },
      });
      if (parsed.after.length > 0) {
        items.push({
          type: "plugin",
          id: "text-after",
          kind: TEXT_KIND,
          version: 1,
          data: { text: parsed.after },
        });
      }
      return { items };
    },
  });

  // Antigravity (agy) reports its plan through update_steps tool calls.
  client.addTimelineTransformer({
    id: "plan-card-steps",
    query: { itemType: "tool_call" },
    transform({ item, phase }) {
      const call = item as {
        name?: unknown;
        detail?: { input?: unknown };
        metadata?: { input?: unknown };
        input?: unknown;
      };
      const input = call.detail?.input ?? call.metadata?.input ?? call.input;
      if (!isStepsToolName(call.name) && !looksLikeStepsInput(input)) return undefined;
      const data = stepsToCardData(input, phase === "streaming" ? "streaming" : "complete");
      if (data === null) return undefined;
      return {
        items: [
          {
            type: "plugin" as const,
            id: "steps",
            kind: CARD_KIND,
            version: 1 as const,
            data,
          },
        ],
      };
    },
  });

  client.addTimelineRenderer({
    kind: CARD_KIND,
    version: 1,
    schema: planCardSchema,
    Component: PlanCard,
  });
  client.addTimelineRenderer({
    kind: TEXT_KIND,
    version: 1,
    schema: planTextSchema,
    Component: PlanText,
  });

  // Composer pill per agent: latest update_steps as "Steps 3/6", tap to expand.
  interface PillRegistration {
    remove(): void;
    update(patch: Record<string, unknown>): void;
  }
  interface PlanState {
    title: string | null;
    entries: PlanCardData["entries"];
  }
  const plans = new Map<string, PlanState>();
  const pillRegs = new Map<string, PillRegistration>();
  const timelineStops = new Map<string, () => void>();
  const lifetime = new AbortController();

  const applyPill = (agentId: string) => {
    const reg = pillRegs.get(agentId);
    if (!reg) return;
    const plan = plans.get(agentId);
    if (!plan || plan.entries.length === 0) {
      reg.update({ visible: false });
      return;
    }
    const total = plan.entries.length;
    const done = plan.entries.filter((entry) => entry.state === "done").length;
    const active = plan.entries.find((entry) => entry.state === "active");
    reg.update({
      visible: true,
      label: `计划 ${done}/${total}`,
      title: active ? active.text : (plan.title ?? "计划"),
      behavior: {
        kind: "popover",
        Content: ({ theme }: { theme: never }) => (
          <PlanPopover title={plan.title} entries={plan.entries} theme={theme} />
        ),
      },
    });
  };

  const setPlan = (agentId: string, data: PlanCardData) => {
    plans.set(agentId, { title: data.title, entries: data.entries });
    applyPill(agentId);
  };

  const refreshPlan = async (agentId: string) => {
    try {
      const handle = client.paseo.agents.ref(agentId);
      const page = await handle.timeline.refetch({ direction: "tail", limit: 40 });
      let latest: PlanCardData | null = null;
      for (const entry of page.entries ?? []) {
        const data = planFromTimelineItem(entry.item);
        if (data) latest = data;
      }
      if (latest) setPlan(agentId, latest);
    } catch {
      // Timeline not readable for this agent; keep whatever we have.
    }
  };

  const observeAgent = (agent: { id: string; workspaceId?: string | null }) => {
    if (lifetime.signal.aborted || !agent.workspaceId) return;
    const { id: agentId, workspaceId } = agent;
    if (!pillRegs.has(agentId)) {
      pillRegs.set(
        agentId,
        client.addComposerPill({
          id: "plan-card-steps",
          workspaceId,
          agentId,
          button: {
            title: "计划步骤",
            icon: "ListChecks",
            label: "计划",
            visible: false,
            behavior: { kind: "action", onPress() {} },
          },
        }) as unknown as PillRegistration,
      );
    }
    applyPill(agentId);
    if (!timelineStops.has(agentId)) {
      try {
        const handle = client.paseo.agents.ref(agentId);
        const unsubscribe = handle.timeline.subscribe((update: {
          event?: { type?: string; item?: unknown };
        }) => {
          const event = update?.event;
          if (!event) return;
          if (event.type === "timeline") {
            const data = planFromTimelineItem(event.item);
            if (data) setPlan(agentId, data);
          } else if (event.type === "replacement") {
            void refreshPlan(agentId);
          }
        });
        timelineStops.set(agentId, () => {
          try {
            (unsubscribe as unknown as () => void)?.();
          } catch {
            // Subscription already gone.
          }
        });
      } catch {
        // Older host without live timeline demand; refetch still covers it.
      }
    }
    void refreshPlan(agentId);
  };

  const forgetAgent = (agentId: string) => {
    pillRegs.get(agentId)?.remove();
    pillRegs.delete(agentId);
    timelineStops.get(agentId)?.();
    timelineStops.delete(agentId);
    plans.delete(agentId);
  };

  void client.paseo.agents
    .list({ subscribe: {}, signal: lifetime.signal })
    .then(({ subscription }) => {
      subscription.subscribe({
        snapshot: ({ entries }) => {
          for (const agentId of [...pillRegs.keys()]) forgetAgent(agentId);
          for (const { agent } of entries) observeAgent(agent);
        },
        update: (message) => {
          if (message.type !== "agent_update") return;
          const update = message.payload;
          if (update.kind === "upsert") return observeAgent(update.agent);
          forgetAgent(update.agentId);
        },
      });
      return undefined;
    })
    .catch(() => undefined);

  return () => {
    lifetime.abort();
    for (const agentId of [...pillRegs.keys()]) forgetAgent(agentId);
  };
}