import type { PluginTimelineItemProps, PluginTheme } from "@getpaseo/plugin/client";
import { Markdown } from "@getpaseo/plugin/client/ui";
import React from "react";
import { Text, View } from "react-native";
import type { PlanCardData, PlanEntry } from "../shared/plan";

export function PlanRows({
  entries,
  theme,
  compact,
}: {
  entries: PlanEntry[];
  theme: PluginTheme;
  compact?: boolean;
}) {
  return (
    <>
      {entries.map((entry, index) => {
        const mark = entry.state === "done" ? "✓" : entry.state === "active" ? "◐" : "○";
        const markColor =
          entry.state === "done"
            ? theme.colors.statusSuccess
            : entry.state === "active"
              ? theme.colors.accent
              : theme.colors.foregroundMuted;
        const textColor =
          entry.state === "todo" ? theme.colors.foregroundMuted : theme.colors.foreground;
        return (
          <View
            key={`${index}-${entry.text}`}
            style={{ flexDirection: "row", alignItems: "flex-start", paddingVertical: 2 }}
          >
            <Text style={{ color: markColor, fontSize: compact ? 12 : 13, marginRight: 8 }}>
              {mark}
            </Text>
            <Text
              style={{
                flex: 1,
                color: textColor,
                fontSize: compact ? 12 : 13,
                lineHeight: compact ? 17 : 19,
                ...(entry.state === "done" ? { textDecorationLine: "line-through" as const } : {}),
              }}
            >
              {entry.text}
            </Text>
          </View>
        );
      })}
    </>
  );
}

export function PlanPopover({
  title,
  entries,
  theme,
}: {
  title: string | null;
  entries: PlanEntry[];
  theme: PluginTheme;
}) {
  const total = entries.length;
  const done = entries.filter((entry) => entry.state === "done").length;
  return (
    <View style={{ minWidth: 260, maxWidth: 380 }}>
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 6,
        }}
      >
        <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
          {title ?? "计划"}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {done}/{total}
        </Text>
      </View>
      <PlanRows entries={entries} theme={theme} compact />
    </View>
  );
}

export function PlanText({ item }: PluginTimelineItemProps<{ text: string }>) {
  return <Markdown>{item.data.text}</Markdown>;
}

export function PlanCard({
  item,
  theme,
  layout,
}: PluginTimelineItemProps<PlanCardData>) {
  const { entries, title } = item.data;
  const total = entries.length;
  const done = entries.filter((entry) => entry.state === "done").length;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const compact = layout.compact;

  return (
    <View
      style={{
        marginVertical: 6,
        paddingHorizontal: 12,
        paddingVertical: compact ? 8 : 10,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 6,
        }}
      >
        <Text
          style={{
            color: theme.colors.foreground,
            fontSize: 13,
            fontWeight: "600",
          }}
        >
          {title ?? "待办"}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {done}/{total}
        </Text>
      </View>

      <View
        style={{
          height: 4,
          borderRadius: 2,
          backgroundColor: theme.colors.border,
          marginBottom: 8,
          overflow: "hidden",
        }}
      >
        <View
          style={{
            width: `${pct}%`,
            height: 4,
            borderRadius: 2,
            backgroundColor: done === total ? theme.colors.statusSuccess : theme.colors.accent,
          }}
        />
      </View>

      <PlanRows entries={entries} theme={theme} />
    </View>
  );
}