import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { usePaseo, useRpc, useSettings, useWorkspaces } from "@getpaseo/plugin/client";
import { ExternalLink, Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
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
  useRemoveAccount,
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

type LoginSignal = "success" | "ineligible" | "failed" | null;

interface LoginWatch {
  phase: "idle" | "opening" | "waiting" | "saving" | "success" | "error";
  message: string;
  number: number | null;
}

const IDLE_LOGIN_WATCH: LoginWatch = { phase: "idle", message: "", number: null };
const LOGIN_POLL_MS = 1_000;
const LOGIN_TIMEOUT_MS = 10 * 60_000;
const LOGIN_SUCCESS_RE =
  /Successfully authenticated\b|Authentication successful|Signed in as\s+[^\s]+@[^\s]+/i;
const LOGIN_INELIGIBLE_RE =
  /Account ineligible:|not eligible for Antigravity|not currently available in your location/i;
const LOGIN_FAILED_RE =
  /Authentication failed|Couldn't sign in|failed to authenticate|Sign-in failed|Login failed/i;
const GOOGLE_COUNTRY_FORM_URL =
  "https://policies.google.com/country-association-form?source=policies-site";
const COUNTRY_FIX_STEPS =
  `当前地区不支持 Antigravity，请到这个地址更换账号地区：${GOOGLE_COUNTRY_FORM_URL} （中国大陆、香港、澳门等不在支持范围；即使账号是 Google AI Pro / Ultra 会员也一样，换 Clash 节点或重复登录都无效）。请用浏览器登录该 Google 账号，改为美国、日本、新加坡等支持地区，理由选「我经常旅行」，约 1 小时后生效，再回来点「重新登录」。`;
const LOCATION_ERROR_RE =
  /UNSUPPORTED_LOCATION|关联国家\/地区|国家\/地区版本|not currently available in your location/i;

function classifyLoginOutput(lines: readonly string[]): LoginSignal {
  const tail = lines.slice(-400);
  // The terminal hard-wraps output, so also test without line breaks to catch split words.
  const text = `${tail.join("\n")}\n${tail.join("")}`;
  if (LOGIN_INELIGIBLE_RE.test(text)) return "ineligible";
  if (LOGIN_FAILED_RE.test(text)) return "failed";
  if (LOGIN_SUCCESS_RE.test(text)) return "success";
  return null;
}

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
      flexShrink: 1,
    },
    loginStatusBlock: {
      gap: 4,
    },
    linkLabel: {
      fontSize: sm,
      color: theme.colors.accent,
      textDecorationLine: "underline" as const,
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
    reloginButton: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: theme.colors.accent,
    },
    reloginLabel: {
      color: theme.colors.accentForeground,
      fontSize: sm,
      fontWeight: "500" as const,
    },
    deleteButton: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 8,
    },
    deleteButtonLabel: {
      color: theme.colors.foregroundMuted,
      fontSize: sm,
    },
    deleteConfirm: {
      gap: 8,
      padding: 10,
      borderRadius: 10,
      backgroundColor: theme.colors.surface2,
    },
    dangerButton: {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      gap: 5,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: theme.colors.statusDanger,
      backgroundColor: theme.colors.surface2,
    },
    dangerButtonLabel: {
      color: theme.colors.statusDanger,
      fontSize: sm,
      fontWeight: "500" as const,
    },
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
  actionsDisabled,
  reloginStatus,
  deleting,
  onSwitch,
  onRelogin,
  onDelete,
}: {
  account: AccountView;
  theme: Theme;
  styles: ScreenStyles;
  mode: QuotaDisplay;
  now: number;
  switching: boolean;
  actionsDisabled: boolean;
  reloginStatus: LoginWatch | null;
  deleting: boolean;
  onSwitch: (account: AccountView) => void;
  onRelogin: (account: AccountView) => void;
  onDelete: (account: AccountView) => void;
}) {
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const name = accountDisplayName(account);
  const rows = windowsOf(account);
  const errorText =
    account.usageStatus === "ok"
      ? null
      : account.usageError ??
        (account.usageStatus === "expired" ? "登录已过期" : "额度不可用");
  const freshness = formatFreshness(account.checkedAt, now);
  const footerLabel = account.alias !== null && account.alias !== "" ? account.email : `账号 #${account.number}`;
  const reloginBusy =
    reloginStatus !== null &&
    (reloginStatus.phase === "opening" ||
      reloginStatus.phase === "waiting" ||
      reloginStatus.phase === "saving");
  const actionsLocked = actionsDisabled || deleting || reloginBusy;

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
        {account.quarantined ? <Badge label="需重新登录" styles={styles} /> : null}
        <View style={styles.headerSpacer} />
        {account.active ? (
          <View style={styles.statusRow}>
            <View style={styles.statusDot} />
            <Text style={styles.statusLabel}>当前</Text>
          </View>
        ) : null}
        {account.quarantined ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`重新登录 ${name}`}
            disabled={actionsLocked}
            onPress={() => onRelogin(account)}
            style={[styles.reloginButton, actionsLocked ? { opacity: 0.5 } : null]}
          >
            <Icon name="LogIn" size={11} color={theme.colors.accentForeground} />
            <Text style={styles.reloginLabel}>{reloginBusy ? "登录中" : "重新登录"}</Text>
          </Pressable>
        ) : !account.active ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`切换到 ${name}`}
            disabled={switching || actionsDisabled || account.disabled}
            onPress={() => onSwitch(account)}
            style={[
              styles.switchButton,
              switching || actionsDisabled || account.disabled ? { opacity: 0.5 } : null,
            ]}
          >
            <Icon name="ArrowLeftRight" size={11} color={theme.colors.foreground} />
            <Text style={styles.switchLabel}>{switching ? "切换中" : "切换"}</Text>
          </Pressable>
        ) : null}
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
      {account.quarantined ? (
        <Text style={styles.error}>
          aswap 已隔离此账号（{account.quarantineReason ?? "登录校验未通过"}）。点右上角「重新登录」重新授权；也可以删除此账号后重新添加。
        </Text>
      ) : null}
      {reloginStatus !== null && reloginStatus.phase !== "idle" ? (
        <View style={styles.loginStatusBlock}>
          <View style={styles.refreshStatusRow}>
            {reloginBusy ? (
              <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
            ) : (
              <Icon
                name={reloginStatus.phase === "success" ? "Check" : "AlertCircle"}
                size={14}
                color={
                  reloginStatus.phase === "success"
                    ? theme.colors.statusSuccess
                    : theme.colors.statusDanger
                }
              />
            )}
            <Text
              style={[
                styles.refreshStatusText,
                reloginStatus.phase === "error"
                  ? { color: theme.colors.statusDanger }
                  : reloginStatus.phase === "success"
                    ? { color: theme.colors.statusSuccess }
                    : { color: theme.colors.foregroundMuted },
              ]}
            >
              {reloginStatus.message}
            </Text>
          </View>
          {reloginStatus.phase === "error" && LOCATION_ERROR_RE.test(reloginStatus.message) ? (
            <ExternalLink
              href={GOOGLE_COUNTRY_FORM_URL}
              accessibilityLabel="打开 Google 国家或地区变更表"
              onError={() => undefined}
            >
              <Text style={styles.linkLabel}>打开 Google 更换账号地区</Text>
            </ExternalLink>
          ) : null}
        </View>
      ) : null}

      {confirmingDelete ? (
        <View style={styles.deleteConfirm}>
          <Text style={styles.error}>
            确定删除账号 #{account.number}？只会从 aswap 移除，不会注销当前 agy 登录。
          </Text>
          <View style={styles.buttonRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`确认删除账号 #${account.number}`}
              disabled={deleting}
              onPress={() => {
                setConfirmingDelete(false);
                onDelete(account);
              }}
              style={[styles.dangerButton, deleting ? { opacity: 0.5 } : null]}
            >
              <Text style={styles.dangerButtonLabel}>{deleting ? "删除中…" : "确认删除"}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="取消删除"
              disabled={deleting}
              onPress={() => setConfirmingDelete(false)}
              style={styles.secondaryButton}
            >
              <Text style={styles.secondaryButtonLabel}>取消</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      <View style={styles.footerRow}>
        <Text style={styles.footer} numberOfLines={1}>
          {footerLabel}
        </Text>
        {freshness !== null ? (
          <Text style={styles.freshness} numberOfLines={1}>
            {freshness}
          </Text>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`删除账号 #${account.number}`}
          disabled={actionsLocked}
          onPress={() => setConfirmingDelete(true)}
          style={[styles.deleteButton, actionsLocked ? { opacity: 0.4 } : null]}
        >
          <Icon name="Trash2" size={12} color={theme.colors.foregroundMuted} />
          <Text style={styles.deleteButtonLabel}>删除</Text>
        </Pressable>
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
  const removeAccount = useRemoveAccount();
  const settings = useSettings(accountsSettings);
  const refreshIntervalMinutes =
    settings.status === "ready"
      ? (settings.values.refreshIntervalMinutes ?? DEFAULT_REFRESH_INTERVAL_MINUTES)
      : DEFAULT_REFRESH_INTERVAL_MINUTES;
  useAutoRefresh(refreshIntervalMinutes);
  const now = useNow();
  const [openingLogin, setOpeningLogin] = useState(false);
  const [loginWatch, setLoginWatch] = useState<LoginWatch>(IDLE_LOGIN_WATCH);
  const loginBusy =
    loginWatch.phase === "opening" || loginWatch.phase === "waiting" || loginWatch.phase === "saving";
  const addLoginWatch = loginWatch.number === null ? loginWatch : IDLE_LOGIN_WATCH;
  const addLoginBusy = addLoginWatch.phase !== "idle" && loginBusy;
  const [showAdd, setShowAdd] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNotice, setRefreshNotice] = useState<RefreshNotice | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loginTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loginRun = useRef(0);
  const loginNodeRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loginRun.current += 1;
      if (loginTimer.current !== null) clearTimeout(loginTimer.current);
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
    void switcher.switchTo(account.number).then((result) => {
      if (!mountedRef.current) return;
      if (result.ok) {
        toast.show(result.message, { variant: "success" });
        toast.show("运行中的会话仍用原账号，新会话使用新账号。", { variant: "info" });
      } else {
        toast.error(result.message);
      }
    });
  };

  const stopLoginWatch = () => {
    loginRun.current += 1;
    if (loginTimer.current !== null) {
      clearTimeout(loginTimer.current);
      loginTimer.current = null;
    }
  };

  const finishLogin = async (
    run: number,
    signal: Exclude<LoginSignal, null>,
    target: AccountView | null,
    restoreActive: number | null,
  ) => {
    if (!mountedRef.current || loginRun.current !== run) return;
    const targetNumber = target?.number ?? null;
    if (signal === "failed") {
      const message = target === null
        ? "Google 授权未完成，请查看登录终端后重试。"
        : `账号 #${target.number} 的 Google 授权未完成，请查看登录终端后重试。`;
      setLoginWatch({ phase: "error", message, number: targetNumber });
      toast.error(message);
      return;
    }
    if (signal === "ineligible") {
      const node = loginNodeRef.current;
      const nodeNote = node === null ? "插件已自动选择 Clash 节点" : `插件已自动选择 Clash 节点「${node}」`;
      const advice = `${nodeNote}，但换节点不会改变结果：${COUNTRY_FIX_STEPS}`;
      const message = target === null
        ? `Google 授权已完成，但 Antigravity 服务端判定该账号所在地区不可用（UNSUPPORTED_LOCATION），登录未保存。${advice}`
        : `Google 授权已完成，但 Antigravity 服务端判定账号 #${target.number}（${target.email}）所在地区不可用（UNSUPPORTED_LOCATION），登录未保存，账号 #${target.number} 仍保持隔离。${advice}`;
      setLoginWatch({ phase: "error", message, number: targetNumber });
      toast.error(message);
      return;
    }
    setLoginWatch({
      phase: "saving",
      message: target === null ? "授权成功，正在保存账号…" : `授权成功，正在保存账号 #${target.number}…`,
      number: targetNumber,
    });
    try {
      const result = await addAccount.mutateAsync(
        target === null
          ? {}
          : { slot: target.number, expectedEmail: target.email, restoreActive },
      );
      if (!mountedRef.current || loginRun.current !== run) return;
      if (!result.ok) {
        setLoginWatch({ phase: "error", message: result.message, number: targetNumber });
        toast.error(result.message);
        return;
      }
      if (target !== null) {
        const message = `账号 #${target.number} 已重新登录并保存。`;
        setLoginWatch({ phase: "success", message, number: targetNumber });
        toast.show(message, { variant: "success" });
        if (result.message.includes("未能恢复")) {
          toast.show(result.message, { variant: "warning" });
        }
        return;
      }
      setLoginWatch({ phase: "success", message: result.message, number: null });
      toast.show(result.message, { variant: "success" });
      toast.show("账号已保存到 aswap。", { variant: "info" });
    } catch (error) {
      if (!mountedRef.current || loginRun.current !== run) return;
      const message = error instanceof Error && error.message.trim() !== "" ? error.message : "保存账号失败。";
      setLoginWatch({ phase: "error", message, number: targetNumber });
      toast.error(message);
    }
  };

  const openLogin = async (target: AccountView | null = null) => {
    const workspaceRef = workspaces[0];
    if (workspaceRef === undefined) {
      toast.error("请先打开一个工作区，再登录账号。");
      return;
    }
    stopLoginWatch();
    loginNodeRef.current = null;
    const run = loginRun.current;
    const targetNumber = target?.number ?? null;
    const restoreActive = target === null ? null : (payload?.activeNumber ?? null);
    setOpeningLogin(true);
    setLoginWatch({
      phase: "opening",
      message: target === null ? "正在打开 agy 登录…" : `正在打开账号 #${target.number} 的重新登录…`,
      number: targetNumber,
    });
    try {
      const info = await loginCommand({});
      if (!mountedRef.current || loginRun.current !== run) return;
      if (!info.ok || info.command === null) {
        const message = info.message ?? "未找到 agy，无法登录。";
        setLoginWatch({ phase: "error", message, number: targetNumber });
        toast.error(message);
        return;
      }
      loginNodeRef.current = info.node;
      const nodeHint =
        info.node === null ? "" : `已自动选择 Clash 节点「${info.node}」。`;
      const terminal = await paseo.workspaces.ref(workspaceRef).terminals.create({
        name: target === null ? "agy 登录" : `agy 重新登录 #${target.number}`,
        command: info.command,
        args: info.args,
      });
      if (!mountedRef.current || loginRun.current !== run) return;
      setLoginWatch({
        phase: "waiting",
        message:
          target === null
            ? `${nodeHint}等待浏览器完成 Google 授权，完成后会自动保存账号…`
            : `${nodeHint}请在浏览器登录 ${target.email}，完成后会自动保存并恢复当前账号…`,
        number: targetNumber,
      });
      toast.show(
        `${nodeHint}${target === null ? "已打开 agy 登录终端，授权完成后会自动保存账号。" : `已打开账号 #${target.number} 的登录终端，授权完成后会自动保存。`}`,
        { variant: "info" },
      );
      const startedAt = Date.now();
      const poll = async (): Promise<void> => {
        if (!mountedRef.current || loginRun.current !== run) return;
        let signal: LoginSignal = null;
        try {
          const capture = await terminal.capture({ stripAnsi: true });
          if (!mountedRef.current || loginRun.current !== run) return;
          signal = classifyLoginOutput(capture.lines);
        } catch {
          // The terminal buffer can be briefly unavailable while the process starts.
        }
        if (!mountedRef.current || loginRun.current !== run) return;
        if (signal !== null) {
          await finishLogin(run, signal, target, restoreActive);
          return;
        }
        if (Date.now() - startedAt >= LOGIN_TIMEOUT_MS) {
          const message = target === null
            ? "等待登录超时，请确认授权完成后点「保存当前登录」。"
            : `等待账号 #${target.number} 登录超时，请查看登录终端后重试。`;
          setLoginWatch({ phase: "error", message, number: targetNumber });
          toast.error(message);
          return;
        }
        loginTimer.current = setTimeout(() => {
          loginTimer.current = null;
          void poll();
        }, LOGIN_POLL_MS);
      };
      void poll();
    } catch (error) {
      if (!mountedRef.current || loginRun.current !== run) return;
      const message = error instanceof Error ? error.message : "无法打开登录终端。";
      setLoginWatch({ phase: "error", message, number: targetNumber });
      toast.error(message);
    } finally {
      if (mountedRef.current && loginRun.current === run) setOpeningLogin(false);
    }
  };

  const saveAccount = () => {
    stopLoginWatch();
    setLoginWatch(IDLE_LOGIN_WATCH);
    addAccount.mutate(
      {},
      {
        onSuccess: (result) => {
          if (result.ok) {
            toast.show(result.message, { variant: "success" });
            toast.show("新账号已加入 aswap。", { variant: "info" });
          } else {
            toast.error(result.message);
          }
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : "保存账号失败。"),
      },
    );
  };

  const onRelogin = (account: AccountView) => {
    void openLogin(account);
  };

  const onDelete = (account: AccountView) => {
    removeAccount.mutate(account.number, {
      onSuccess: (result) => {
        if (!mountedRef.current) return;
        if (result.ok) {
          if (loginWatch.number === account.number) setLoginWatch(IDLE_LOGIN_WATCH);
          toast.show(result.message, { variant: "success" });
        } else {
          toast.error(result.message);
        }
      },
      onError: (error) => {
        if (mountedRef.current) {
          toast.error(error instanceof Error ? error.message : "删除账号失败。");
        }
      },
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

          {switcher.isPending ? (
            <View style={styles.refreshStatusRow} accessibilityLiveRegion="polite">
              <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
              <Text
                style={[styles.refreshStatusText, { color: theme.colors.foregroundMuted }]}
                numberOfLines={2}
              >
                {switcher.job.stage || `正在切换到账号${switcher.job.number ?? ""}…`}
              </Text>
            </View>
          ) : null}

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
              switching={switcher.pendingNumber === account.number}
              actionsDisabled={switcher.isPending || loginBusy || removeAccount.isPending}
              reloginStatus={loginWatch.number === account.number ? loginWatch : null}
              deleting={removeAccount.isPending && removeAccount.variables === account.number}
              onSwitch={onSwitch}
              onRelogin={onRelogin}
              onDelete={onDelete}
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
                点击「登录新账号」在终端完成 Google 授权，完成后会自动保存到 aswap；也可手动点「保存当前登录」。
              </Text>
              {addLoginWatch.phase !== "idle" ? (
                <View style={styles.loginStatusBlock}>
                  <View style={styles.refreshStatusRow}>
                    {addLoginWatch.phase === "opening" ||
                    addLoginWatch.phase === "waiting" ||
                    addLoginWatch.phase === "saving" ? (
                      <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
                    ) : (
                      <Icon
                        name={addLoginWatch.phase === "success" ? "Check" : "AlertCircle"}
                        size={14}
                        color={
                          addLoginWatch.phase === "success"
                            ? theme.colors.statusSuccess
                            : theme.colors.statusDanger
                        }
                      />
                    )}
                    <Text
                      style={[
                        styles.refreshStatusText,
                        addLoginWatch.phase === "error"
                          ? { color: theme.colors.statusDanger }
                          : addLoginWatch.phase === "success"
                            ? { color: theme.colors.statusSuccess }
                            : { color: theme.colors.foregroundMuted },
                      ]}
                    >
                      {addLoginWatch.message}
                    </Text>
                  </View>
                  {addLoginWatch.phase === "error" && LOCATION_ERROR_RE.test(addLoginWatch.message) ? (
                    <ExternalLink
                      href={GOOGLE_COUNTRY_FORM_URL}
                      accessibilityLabel="打开 Google 国家或地区变更表"
                      onError={() => undefined}
                    >
                      <Text style={styles.linkLabel}>打开 Google 更换账号地区</Text>
                    </ExternalLink>
                  ) : null}
                </View>
              ) : null}
              <View style={styles.buttonRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="登录新的 Google 账号"
                  disabled={addLoginBusy || removeAccount.isPending}
                  onPress={() => {
                    void openLogin();
                  }}
                  style={[
                    styles.primaryButton,
                    addLoginBusy || removeAccount.isPending ? { opacity: 0.5 } : null,
                  ]}
                >
                  <Icon name="LogIn" size={12} color={theme.colors.accentForeground} />
                  <Text style={styles.primaryButtonLabel}>
                    {addLoginWatch.phase === "opening"
                      ? "打开中…"
                      : addLoginWatch.phase === "waiting"
                        ? "等待授权…"
                        : addLoginWatch.phase === "saving"
                          ? "保存中…"
                          : "登录新账号"}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="保存当前 agy 登录"
                  disabled={addAccount.isPending || loginBusy}
                  onPress={saveAccount}
                  style={[
                    styles.secondaryButton,
                    addAccount.isPending || loginBusy ? { opacity: 0.5 } : null,
                  ]}
                >
                  <Icon name="Save" size={12} color={theme.colors.foreground} />
                  <Text style={styles.secondaryButtonLabel}>
                    {addAccount.isPending || loginWatch.phase === "saving"
                      ? "保存中…"
                      : "保存当前登录"}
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
