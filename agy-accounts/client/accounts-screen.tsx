import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { usePaseo, useRpc, useSettings, useWorkspaces } from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Animated, Easing, Pressable, Text, View } from "react-native";
import {
  accountDisplayName,
  loginCommandRpc,
  type AccountView,
  type AccountsPayload,
  type QuotaPool,
  type QuotaWindow,
  type RunningInstanceView,
} from "../shared/accounts.js";
import {
  accountsSettings,
  DEFAULT_REFRESH_INTERVAL_MINUTES,
  formatRefreshInterval,
} from "../shared/settings.js";
import {
  activeAccount,
  finishManualRefresh,
  subscribeAutoRefresh,
  tryStartManualRefresh,
  useAccountsQuery,
  useAddAccount,
  useAutoRefresh,
  useRefreshAccounts,
  useSwitchAccount,
  windowTone,
  type QuotaDisplay,
} from "./accounts";
import {
  formatDisplayPct,
  formatFreshness,
  formatResetLabel,
  formatResetTime,
  useNow,
} from "./usage-format";

type Theme = PluginScreenProps["theme"];
type Layout = PluginScreenProps["layout"];
type ScreenStyles = ReturnType<typeof createStyles>;
type RefreshNotice = { kind: "refreshing" | "success" | "error"; message: string };

function RefreshGlyph({
  spinning,
  success,
  failed,
  theme,
}: {
  spinning: boolean;
  success: boolean;
  failed: boolean;
  theme: Theme;
}) {
  const progress = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!spinning) {
      progress.stopAnimation();
      progress.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: 700,
        easing: Easing.linear,
        useNativeDriver: false,
      }),
    );
    loop.start();
    return () => {
      loop.stop();
      progress.setValue(0);
    };
  }, [spinning, progress]);

  if (success) {
    return <Icon name="Check" size={15} color={theme.colors.statusSuccess} />;
  }
  if (failed) {
    return <Icon name="AlertCircle" size={15} color={theme.colors.statusDanger} />;
  }
  const rotate = progress.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  return (
    <Animated.View style={{ transform: [{ rotate }] }}>
      <Icon
        name="RefreshCw"
        size={15}
        color={spinning ? theme.colors.foreground : theme.colors.foregroundMuted}
      />
    </Animated.View>
  );
}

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
    toolbar: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 8,
      minHeight: 32,
    },
    toolbarSubtitle: {
      flex: 1,
      color: theme.colors.foregroundMuted,
      fontSize: sm,
    },
    segmented: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      padding: 2,
      borderRadius: 9,
      backgroundColor: theme.colors.surface2,
    },
    segment: {
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: "transparent",
    },
    segmentSelected: {
      backgroundColor: theme.colors.surface0,
      borderColor: theme.colors.border,
    },
    segmentLabel: { color: theme.colors.foregroundMuted, fontSize: sm },
    segmentLabelSelected: { color: theme.colors.foreground, fontWeight: "500" as const },
    refreshButton: {
      width: 30,
      height: 30,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: "transparent",
      alignItems: "center" as const,
      justifyContent: "center" as const,
    },
    refreshButtonActive: {
      backgroundColor: theme.colors.surface1,
      borderColor: theme.colors.border,
    },
    refreshButtonPressed: {
      backgroundColor: theme.colors.surface2,
      transform: [{ scale: 0.92 }],
    },
    refreshStatusRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 6,
      paddingHorizontal: 2,
    },
    refreshStatusText: {
      fontSize: sm,
    },
    refreshSuccessDot: {
      width: 7,
      height: 7,
      borderRadius: 4,
      backgroundColor: theme.colors.statusSuccess,
    },
    card: {
      backgroundColor: theme.colors.surface1,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: theme.colors.border,
      padding: 16,
      gap: 12,
      overflow: "hidden" as const,
    },
    cardHeader: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 8,
    },
    cardName: {
      flexShrink: 1,
      color: theme.colors.foreground,
      fontSize: base,
    },
    badge: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: 6,
      backgroundColor: theme.colors.surface2,
    },
    badgeLabel: {
      color: theme.colors.foregroundMuted,
      fontSize: Math.max(10, sm - 1),
      fontWeight: "500" as const,
    },
    headerSpacer: { flex: 1 },
    statusRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 5,
    },
    statusDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: theme.colors.statusSuccess,
    },
    statusLabel: { color: theme.colors.foregroundMuted, fontSize: sm },
    switchButton: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: theme.colors.surface2,
    },
    switchLabel: { color: theme.colors.foreground, fontSize: sm, fontWeight: "500" as const },
    bars: { gap: 4 },
    windowRow: { gap: 3, paddingVertical: 6 },
    windowLabelRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 8,
    },
    windowLabel: {
      flex: 1,
      color: theme.colors.foreground,
      fontSize: sm,
      fontWeight: "500" as const,
    },
    windowValue: { flexShrink: 0, color: theme.colors.foreground, fontSize: sm },
    meterTrack: {
      height: 6,
      borderRadius: 3,
      backgroundColor: theme.colors.surface2,
      overflow: "hidden" as const,
    },
    meterFill: { height: "100%" as const, borderRadius: 999 },
    datapoints: {
      color: theme.colors.foregroundMuted,
      fontSize: sm,
      fontWeight: "400" as const,
    },
    notice: {
      color: theme.colors.foregroundMuted,
      fontSize: sm,
      lineHeight: sm * 1.4,
    },
    error: {
      color: theme.colors.statusDanger,
      fontSize: sm,
      lineHeight: sm * 1.4,
    },
    footerRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 8,
    },
    footer: {
      flex: 1,
      color: theme.colors.foregroundMuted,
      fontSize: sm,
    },
    freshness: {
      flexShrink: 0,
      color: theme.colors.foregroundMuted,
      fontSize: sm,
    },
    sectionTitle: {
      color: theme.colors.foregroundMuted,
      fontSize: sm,
    },
    detailRow: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "space-between" as const,
      gap: 8,
    },
    detailLabel: {
      flexShrink: 1,
      color: theme.colors.foregroundMuted,
      fontSize: sm,
    },
    detailValue: {
      color: theme.colors.foreground,
      fontSize: sm,
    },
    emptyCard: {
      backgroundColor: theme.colors.surface1,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: theme.colors.border,
      padding: 16,
      gap: 12,
      alignItems: "center" as const,
    },
    emptyText: {
      color: theme.colors.foregroundMuted,
      fontSize: base,
      textAlign: "center" as const,
    },
    buttonRow: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8 },
    primaryButton: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 8,
      backgroundColor: theme.colors.accent,
    },
    primaryButtonLabel: {
      color: theme.colors.accentForeground,
      fontSize: sm,
      fontWeight: "500" as const,
    },
    secondaryButton: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 8,
      backgroundColor: theme.colors.surface2,
    },
    secondaryButtonLabel: {
      color: theme.colors.foreground,
      fontSize: sm,
    },
    addToggle: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "center" as const,
      gap: 6,
      paddingVertical: 10,
    },
    addToggleLabel: {
      color: theme.colors.foregroundMuted,
      fontSize: sm,
    },
    hint: {
      color: theme.colors.foregroundMuted,
      fontSize: sm,
      textAlign: "center" as const,
    },
  };
}

function Segmented({
  value,
  onChange,
  styles,
}: {
  value: QuotaDisplay;
  onChange: (next: QuotaDisplay) => void;
  styles: ScreenStyles;
}) {
  const options: { id: QuotaDisplay; label: string }[] = [
    { id: "used", label: "已使用" },
    { id: "remaining", label: "剩余" },
  ];
  return (
    <View style={styles.segmented}>
      {options.map((option) => {
        const selected = option.id === value;
        return (
          <Pressable
            key={option.id}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={selected ? `${option.label}额度` : `切换到${option.label}额度`}
            onPress={() => onChange(option.id)}
            style={[styles.segment, selected ? styles.segmentSelected : null]}
          >
            <Text
              style={[styles.segmentLabel, selected ? styles.segmentLabelSelected : null]}
              numberOfLines={1}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function Badge({ label, styles }: { label: string; styles: ScreenStyles }) {
  return (
    <View style={styles.badge}>
      <Text style={styles.badgeLabel} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

function toneFill(tone: string, theme: Theme): string {
  if (tone === theme.colors.statusDanger) return theme.colors.statusDanger;
  if (tone === theme.colors.statusWarning) return theme.colors.statusWarning;
  return theme.colors.statusSuccess;
}

function WindowBar({
  pool,
  window,
  mode,
  now,
  theme,
  styles,
}: {
  pool: QuotaPool;
  window: QuotaWindow;
  mode: QuotaDisplay;
  now: number;
  theme: Theme;
  styles: ScreenStyles;
}) {
  const pct = mode === "used" ? window.usedPct : window.remainingPct;
  const percent = pct === null ? 0 : Math.min(100, Math.max(0, pct));
  const tone = toneFill(windowTone(window, theme.colors), theme);
  const value = pct === null ? "—" : formatDisplayPct(pct, mode);
  const datapoints = [
    formatResetLabel(window.resetsAt, now),
    formatResetTime(window.resetsAt, now),
  ].filter((entry): entry is string => entry !== null && entry !== "");

  return (
    <View style={styles.windowRow}>
      <View style={styles.windowLabelRow}>
        <Text style={styles.windowLabel} numberOfLines={1}>
          {pool.label} · {window.label}
        </Text>
        <Text style={styles.windowValue} numberOfLines={1}>
          {value}
        </Text>
      </View>
      <View style={styles.meterTrack}>
        <View style={[styles.meterFill, { width: `${percent}%`, backgroundColor: tone }]} />
      </View>
      {datapoints.length > 0 ? (
        <Text style={styles.datapoints} numberOfLines={2}>
          {datapoints.join("\u00a0· ")}
        </Text>
      ) : null}
    </View>
  );
}

function windowsOf(account: AccountView): { pool: QuotaPool; window: QuotaWindow }[] {
  const rows: { pool: QuotaPool; window: QuotaWindow }[] = [];
  for (const pool of account.pools) {
    for (const window of pool.windows) {
      if (window.disabled) continue;
      if (window.usedPct === null && window.remainingPct === null) continue;
      rows.push({ pool, window });
    }
  }
  return rows;
}

function AccountCard({
  account,
  theme,
  styles,
  mode,
  now,
  switching,
  onSwitch,
}: {
  account: AccountView;
  theme: Theme;
  styles: ScreenStyles;
  mode: QuotaDisplay;
  now: number;
  switching: boolean;
  onSwitch: (account: AccountView) => void;
}) {
  const name = accountDisplayName(account);
  const rows = windowsOf(account);
  const errorText =
    account.usageStatus === "ok"
      ? null
      : account.usageError ??
        (account.usageStatus === "expired" ? "登录已过期" : "额度不可用");
  const freshness = formatFreshness(account.checkedAt, now);
  const footerLabel = account.alias !== null && account.alias !== "" ? account.email : `账号 #${account.number}`;

  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <Icon name="Sparkles" size={14} color={theme.colors.foregroundMuted} />
        <Text style={styles.cardName} numberOfLines={1}>
          {name}
        </Text>
        {account.planLabel !== null && account.planLabel !== "" ? (
          <Badge label={account.planLabel} styles={styles} />
        ) : null}
        {account.disabled ? <Badge label="停用" styles={styles} /> : null}
        <View style={styles.headerSpacer} />
        {account.active ? (
          <View style={styles.statusRow}>
            <View style={styles.statusDot} />
            <Text style={styles.statusLabel}>当前</Text>
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`切换到 ${name}`}
            disabled={switching || account.disabled}
            onPress={() => onSwitch(account)}
            style={[styles.switchButton, switching ? { opacity: 0.5 } : null]}
          >
            <Icon name="ArrowLeftRight" size={11} color={theme.colors.foreground} />
            <Text style={styles.switchLabel}>{switching ? "切换中" : "切换"}</Text>
          </Pressable>
        )}
      </View>

      {rows.length > 0 ? (
        <View style={styles.bars}>
          {rows.map(({ pool, window }) => (
            <WindowBar
              key={`${pool.id}-${window.id}`}
              pool={pool}
              window={window}
              mode={mode}
              now={now}
              theme={theme}
              styles={styles}
            />
          ))}
        </View>
      ) : errorText === null ? (
        <Text style={styles.notice}>暂无额度数据</Text>
      ) : null}

      {errorText !== null ? <Text style={styles.error}>{errorText}</Text> : null}

      <View style={styles.footerRow}>
        <Text style={styles.footer} numberOfLines={1}>
          {footerLabel}
        </Text>
        {freshness !== null ? (
          <Text style={styles.freshness} numberOfLines={1}>
            {freshness}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function InstanceRow({
  instance,
  styles,
}: {
  instance: RunningInstanceView;
  styles: ScreenStyles;
}) {
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailLabel} numberOfLines={1}>
        {instance.mode} · {instance.accountNumber === null ? "未知账号" : `#${instance.accountNumber}`}
      </Text>
      <Text style={[styles.detailValue, { flexShrink: 1 }]} numberOfLines={1}>
        {instance.cwd}
      </Text>
    </View>
  );
}

export function AccountsScreen({ theme, layout, openScreen }: PluginScreenProps) {
  const toast = useToast();
  const paseo = usePaseo();
  const workspaces = useWorkspaces();
  const loginCommand = useRpc(loginCommandRpc);
  const accounts = useAccountsQuery();
  const refresh = useRefreshAccounts();
  const switcher = useSwitchAccount();
  const addAccount = useAddAccount();
  const settings = useSettings(accountsSettings);
  const refreshIntervalMinutes =
    settings.status === "ready"
      ? (settings.values.refreshIntervalMinutes ?? DEFAULT_REFRESH_INTERVAL_MINUTES)
      : DEFAULT_REFRESH_INTERVAL_MINUTES;
  useAutoRefresh(refreshIntervalMinutes);
  const now = useNow();
  const [pendingNumber, setPendingNumber] = useState<number | null>(null);
  const [openingLogin, setOpeningLogin] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNotice, setRefreshNotice] = useState<RefreshNotice | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
    };
  }, []);
  const savedMode: QuotaDisplay | null =
    settings.status === "ready" ? settings.values.displayMode : null;
  const [mode, setMode] = useState<QuotaDisplay>(savedMode ?? "used");

  useEffect(() => {
    if (savedMode !== null) setMode(savedMode);
  }, [savedMode]);

  const changeMode = (next: QuotaDisplay) => {
    setMode(next);
    if (settings.status === "ready") {
      void settings.save({ ...settings.values, displayMode: next }, settings.revision);
    }
  };

  const styles = useMemo(() => createStyles(theme, layout.compact), [theme, layout.compact]);

  const payload: AccountsPayload | undefined = accounts.data;
  const current = activeAccount(payload);

  const onSwitch = (account: AccountView) => {
    setPendingNumber(account.number);
    switcher.mutate(account.number, {
      onSuccess: (result) => {
        if (result.ok) {
          toast.show(result.message, { variant: "success" });
          toast.show("运行中的会话仍用原账号，新会话使用新账号。", { variant: "info" });
        } else {
          toast.error(result.message);
        }
      },
      onError: (error) => toast.error(error instanceof Error ? error.message : "切换账号失败。"),
      onSettled: () => setPendingNumber(null),
    });
  };

  const openLogin = async () => {
    const workspaceRef = workspaces[0];
    if (workspaceRef === undefined) {
      toast.error("请先打开一个工作区，再登录新账号。");
      return;
    }
    setOpeningLogin(true);
    try {
      const info = await loginCommand({});
      if (!info.ok || info.command === null) {
        toast.error(info.message ?? "未找到 agy，无法登录。");
        return;
      }
      await paseo.workspaces.ref(workspaceRef).terminals.create({
        name: "agy 登录",
        command: info.command,
        args: info.args,
      });
      toast.show("已在终端打开 agy 登录，授权完成后点「保存当前登录」。", { variant: "info" });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "无法打开登录终端。");
    } finally {
      setOpeningLogin(false);
    }
  };

  const saveAccount = () => {
    addAccount.mutate(undefined, {
      onSuccess: (result) => {
        if (result.ok) {
          toast.show(result.message, { variant: "success" });
          toast.show("新账号已加入 aswap。", { variant: "info" });
        } else {
          toast.error(result.message);
        }
      },
      onError: (error) => toast.error(error instanceof Error ? error.message : "保存账号失败。"),
    });
  };

  const scheduleNoticeClear = (ms: number) => {
    if (noticeTimer.current !== null) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => {
      noticeTimer.current = null;
      if (mountedRef.current) setRefreshNotice(null);
    }, ms);
  };

  const refreshCurrent = async () => {
    if (!tryStartManualRefresh()) return;
    if (noticeTimer.current !== null) {
      clearTimeout(noticeTimer.current);
      noticeTimer.current = null;
    }
    setRefreshing(true);
    setRefreshNotice({ kind: "refreshing", message: "正在刷新额度…" });
    const startedAt = Date.now();
    try {
      await refresh.mutateAsync();
      const remaining = Math.max(0, 650 - (Date.now() - startedAt));
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
      if (!mountedRef.current) return;
      const time = new Date().toLocaleTimeString("zh-CN", { hour12: false });
      const message = `额度已刷新 · ${time}`;
      setRefreshNotice({ kind: "success", message });
      toast.show(message, { variant: "success" });
      scheduleNoticeClear(4000);
    } catch (error) {
      if (!mountedRef.current) return;
      const detail =
        error instanceof Error && error.message.trim() !== "" ? error.message : "刷新失败。";
      setRefreshNotice({ kind: "error", message: `刷新失败：${detail}` });
      toast.error(detail);
      scheduleNoticeClear(6000);
    } finally {
      finishManualRefresh();
      if (mountedRef.current) setRefreshing(false);
    }
  };

  useEffect(() => {
    return subscribeAutoRefresh((event) => {
      if (!mountedRef.current) return;
      if (noticeTimer.current !== null) {
        clearTimeout(noticeTimer.current);
        noticeTimer.current = null;
      }
      if (event.kind === "start") {
        setRefreshing(true);
        setRefreshNotice({ kind: "refreshing", message: "正在自动刷新额度…" });
        return;
      }
      setRefreshing(false);
      if (event.kind === "success") {
        const time = event.at.toLocaleTimeString("zh-CN", { hour12: false });
        setRefreshNotice({ kind: "success", message: `已自动刷新 · ${time}` });
        scheduleNoticeClear(4000);
      } else {
        setRefreshNotice({ kind: "error", message: `自动刷新失败：${event.message}` });
        scheduleNoticeClear(6000);
      }
    });
  }, []);

  const runningCount = payload?.runningInstances.length ?? 0;

  return (
    <View style={styles.screen}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <View style={styles.column}>
          <View style={styles.toolbar}>
            <Text style={styles.toolbarSubtitle} numberOfLines={1}>
              {current === null ? "未检测到 aswap 账号" : `当前 ${accountDisplayName(current)}`}
              {runningCount > 0 ? ` · ${runningCount} 个 agy 会话` : ""}
            </Text>
            <Segmented value={mode} onChange={changeMode} styles={styles} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="打开设置"
              hitSlop={6}
              onPress={() => openScreen({ screenId: "settings" })}
              style={({ pressed }) => [
                styles.refreshButton,
                pressed ? styles.refreshButtonPressed : null,
              ]}
            >
              <Icon name="Settings" size={15} color={theme.colors.foregroundMuted} />
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={refreshing ? "正在刷新额度" : "刷新当前额度"}
              accessibilityState={{ busy: refreshing, disabled: refreshing }}
              disabled={refreshing}
              hitSlop={6}
              onPress={() => {
                void refreshCurrent();
              }}
              style={({ pressed }) => [
                styles.refreshButton,
                refreshing ? styles.refreshButtonActive : null,
                pressed && !refreshing ? styles.refreshButtonPressed : null,
              ]}
            >
              <RefreshGlyph
                spinning={refreshing}
                success={!refreshing && refreshNotice?.kind === "success"}
                failed={!refreshing && refreshNotice?.kind === "error"}
                theme={theme}
              />
            </Pressable>
          </View>

          {refreshNotice !== null ? (
            <View style={styles.refreshStatusRow} accessibilityLiveRegion="polite">
              {refreshNotice.kind === "refreshing" ? (
                <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
              ) : null}
              {refreshNotice.kind === "success" ? (
                <View style={styles.refreshSuccessDot} />
              ) : null}
              {refreshNotice.kind === "error" ? (
                <Icon name="AlertCircle" size={13} color={theme.colors.statusDanger} />
              ) : null}
              <Text
                style={[
                  styles.refreshStatusText,
                  refreshNotice.kind === "success"
                    ? { color: theme.colors.statusSuccess }
                    : refreshNotice.kind === "error"
                      ? { color: theme.colors.statusDanger }
                      : { color: theme.colors.foregroundMuted },
                ]}
                numberOfLines={2}
              >
                {refreshNotice.message}
              </Text>
            </View>
          ) : null}

          {accounts.isPending ? <Text style={styles.hint}>正在加载用量...</Text> : null}
          {accounts.isError ? (
            <Text style={styles.error}>
              {accounts.error instanceof Error ? accounts.error.message : "读取账号失败。"}
            </Text>
          ) : null}
          {payload?.error ? <Text style={styles.error}>{payload.error}</Text> : null}
          {payload?.available === false ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyText}>未找到 aswap</Text>
              <Text style={styles.notice}>
                {payload.installHint ?? "安装 antigravity-swap 后即可在 Paseo 内切换账号。"}
              </Text>
            </View>
          ) : null}

          {payload?.accounts.map((account) => (
            <AccountCard
              key={account.number}
              account={account}
              theme={theme}
              styles={styles}
              mode={mode}
              now={now}
              switching={pendingNumber === account.number}
              onSwitch={onSwitch}
            />
          ))}

          {runningCount > 0 && payload !== undefined ? (
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>正在运行的 agy 会话</Text>
              {payload.runningInstances.slice(0, 4).map((instance) => (
                <InstanceRow key={instance.pid} instance={instance} styles={styles} />
              ))}
              {runningCount > 4 ? (
                <Text style={styles.notice}>还有 {runningCount - 4} 个会话…</Text>
              ) : null}
            </View>
          ) : null}

          {showAdd ? (
            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <Icon name="Plus" size={14} color={theme.colors.foregroundMuted} />
                <Text style={styles.cardName}>添加账号</Text>
                <View style={styles.headerSpacer} />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="收起添加账号"
                  onPress={() => setShowAdd(false)}
                  style={styles.refreshButton}
                >
                  <Icon name="ChevronUp" size={16} color={theme.colors.foregroundMuted} />
                </Pressable>
              </View>
              <Text style={styles.notice}>
                先在终端完成 Google 授权，再把当前 agy 登录保存到 aswap。
              </Text>
              <View style={styles.buttonRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="登录新的 Google 账号"
                  disabled={openingLogin}
                  onPress={() => {
                    void openLogin();
                  }}
                  style={[styles.primaryButton, openingLogin ? { opacity: 0.5 } : null]}
                >
                  <Icon name="LogIn" size={12} color={theme.colors.accentForeground} />
                  <Text style={styles.primaryButtonLabel}>
                    {openingLogin ? "打开中…" : "登录新账号"}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="保存当前 agy 登录"
                  disabled={addAccount.isPending}
                  onPress={saveAccount}
                  style={[styles.secondaryButton, addAccount.isPending ? { opacity: 0.5 } : null]}
                >
                  <Icon name="Save" size={12} color={theme.colors.foreground} />
                  <Text style={styles.secondaryButtonLabel}>
                    {addAccount.isPending ? "保存中…" : "保存当前登录"}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="展开添加账号"
              onPress={() => setShowAdd(true)}
              style={styles.addToggle}
            >
              <Icon name="Plus" size={13} color={theme.colors.foregroundMuted} />
              <Text style={styles.addToggleLabel}>添加账号</Text>
            </Pressable>
          )}

          <Text style={styles.hint}>
            {mode === "used" ? "显示已使用额度" : "显示剩余额度"} ·{" "}
            {refreshIntervalMinutes > 0
              ? `${formatRefreshInterval(refreshIntervalMinutes)}自动刷新`
              : "自动刷新已关闭"}{" "}
            · 可点右上角手动刷新
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}
