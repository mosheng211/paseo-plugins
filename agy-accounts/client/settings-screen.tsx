import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import {
  accountsSettings,
  DEFAULT_REFRESH_INTERVAL_MINUTES,
  formatRefreshInterval,
} from "../shared/settings.js";

type Theme = PluginScreenProps["theme"];
type Layout = PluginScreenProps["layout"];
type ScreenStyles = ReturnType<typeof createStyles>;

const INTERVAL_OPTIONS: readonly { minutes: number; label: string; hint: string | null }[] = [
  { minutes: 0, label: "关闭", hint: "不自动刷新，只在点击右上角刷新按钮时查询。" },
  { minutes: 15, label: "每 15 分钟", hint: null },
  { minutes: 30, label: "每 30 分钟", hint: "默认" },
  { minutes: 60, label: "每 1 小时", hint: null },
  { minutes: 120, label: "每 2 小时", hint: null },
];

function createStyles(theme: Theme, compact: boolean) {
  const sm = theme.fontSize?.sm ?? 12;
  const base = theme.fontSize?.base ?? 14;
  return {
    screen: { flex: 1, backgroundColor: theme.colors.surface0 },
    scroll: { flex: 1 },
    scrollContent: {
      paddingHorizontal: compact ? 16 : 24,
      paddingTop: compact ? 12 : 16,
      paddingBottom: 32,
      alignItems: "center" as const,
    },
    column: { width: "100%" as const, maxWidth: 640, gap: 12 },
    sectionTitle: {
      color: theme.colors.foregroundMuted,
      fontSize: sm,
      paddingHorizontal: 2,
    },
    card: {
      backgroundColor: theme.colors.surface1,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: theme.colors.border,
      padding: 16,
      gap: 8,
    },
    cardHeader: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 8,
    },
    cardTitle: {
      flex: 1,
      color: theme.colors.foreground,
      fontSize: base,
      fontWeight: "500" as const,
    },
    currentValue: {
      color: theme.colors.foregroundMuted,
      fontSize: sm,
    },
    description: {
      color: theme.colors.foregroundMuted,
      fontSize: sm,
      lineHeight: sm * 1.45,
    },
    optionList: {
      gap: 2,
      marginTop: 4,
    },
    optionRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 10,
      paddingHorizontal: 10,
      paddingVertical: 10,
      borderRadius: 10,
    },
    optionRowSelected: {
      backgroundColor: theme.colors.surface2,
    },
    radio: {
      width: 18,
      height: 18,
      borderRadius: 9,
      borderWidth: 2,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      borderColor: theme.colors.border,
    },
    radioSelected: {
      borderColor: theme.colors.accent,
    },
    radioDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: theme.colors.accent,
    },
    optionText: {
      flex: 1,
      color: theme.colors.foregroundMuted,
      fontSize: base,
    },
    optionTextSelected: {
      color: theme.colors.foreground,
      fontWeight: "500" as const,
    },
    hint: {
      color: theme.colors.foregroundMuted,
      fontSize: sm,
    },
    noticeCard: {
      backgroundColor: theme.colors.surface1,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: theme.colors.border,
      padding: 16,
      gap: 8,
    },
    noticeRow: {
      flexDirection: "row" as const,
      alignItems: "flex-start" as const,
      gap: 8,
    },
    noticeText: {
      flex: 1,
      color: theme.colors.foregroundMuted,
      fontSize: sm,
      lineHeight: sm * 1.45,
    },
    backButton: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      gap: 6,
      paddingVertical: 10,
    },
    backLabel: {
      color: theme.colors.foregroundMuted,
      fontSize: sm,
    },
    savingRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 6,
      paddingHorizontal: 2,
    },
    savingText: {
      color: theme.colors.foregroundMuted,
      fontSize: sm,
    },
  };
}

export function SettingsScreen({ theme, layout, openScreen }: PluginScreenProps) {
  const settings = useSettings(accountsSettings);
  const toast = useToast();
  const styles: ScreenStyles = useMemo(() => createStyles(theme, layout.compact), [theme, layout.compact]);
  const selected =
    settings.status === "ready"
      ? (settings.values.refreshIntervalMinutes ?? DEFAULT_REFRESH_INTERVAL_MINUTES)
      : DEFAULT_REFRESH_INTERVAL_MINUTES;

  const chooseInterval = async (minutes: number) => {
    if (settings.status !== "ready" || settings.saving) return;
    if (minutes === selected) return;
    const saved = await settings.save(
      { ...settings.values, refreshIntervalMinutes: minutes },
      settings.revision,
    );
    if (saved) {
      toast.show(
        minutes <= 0 ? "已关闭自动刷新" : `已保存：${formatRefreshInterval(minutes)}自动刷新`,
        { variant: "success" },
      );
    } else {
      toast.error("保存设置失败，请重试。");
    }
  };

  return (
    <View style={styles.screen}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <View style={styles.column}>
          <Text style={styles.sectionTitle}>刷新</Text>
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Icon name="Clock" size={15} color={theme.colors.foregroundMuted} />
              <Text style={styles.cardTitle}>自动刷新间隔</Text>
              <Text style={styles.currentValue}>{formatRefreshInterval(selected)}</Text>
            </View>
            <Text style={styles.description}>
              按这个间隔自动查询一次当前账号的额度（通过 Clash 代理）。手动刷新不受此设置影响。
            </Text>
            <View style={styles.optionList}>
              {INTERVAL_OPTIONS.map((option) => {
                const isSelected = option.minutes === selected;
                return (
                  <Pressable
                    key={option.minutes}
                    accessibilityRole="radio"
                    accessibilityLabel={option.label}
                    accessibilityState={{ selected: isSelected, disabled: settings.saving }}
                    disabled={settings.saving || settings.status !== "ready"}
                    onPress={() => {
                      void chooseInterval(option.minutes);
                    }}
                    style={({ pressed }) => [
                      styles.optionRow,
                      isSelected ? styles.optionRowSelected : null,
                      pressed && !settings.saving ? { opacity: 0.7 } : null,
                    ]}
                  >
                    <View style={[styles.radio, isSelected ? styles.radioSelected : null]}>
                      {isSelected ? <View style={styles.radioDot} /> : null}
                    </View>
                    <Text
                      style={[styles.optionText, isSelected ? styles.optionTextSelected : null]}
                    >
                      {option.label}
                    </Text>
                    {option.hint !== null ? (
                      <Text style={styles.hint}>{option.hint}</Text>
                    ) : null}
                    {isSelected ? (
                      <Icon name="Check" size={15} color={theme.colors.accent} />
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          </View>

          {settings.saving ? (
            <View style={styles.savingRow}>
              <Text style={styles.savingText}>正在保存…</Text>
            </View>
          ) : null}

          <View style={styles.noticeCard}>
            <View style={styles.noticeRow}>
              <Icon name="Info" size={14} color={theme.colors.foregroundMuted} />
              <Text style={styles.noticeText}>
                自动刷新会在 Paseo 的插件入口（侧边栏、聊天框胶囊）或插件页打开期间按间隔运行；手动点击右上角的刷新按钮随时可以立即刷新。
              </Text>
            </View>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="返回 Antigravity 账号"
            onPress={() => openScreen({ screenId: "accounts" })}
            style={styles.backButton}
          >
            <Icon name="ArrowLeft" size={14} color={theme.colors.foregroundMuted} />
            <Text style={styles.backLabel}>返回账号页</Text>
          </Pressable>
        </View>
      </ScrollView>
    </View>
  );
}
