import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { usePaseo, useRpc, useSettings, useWorkspaces } from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  accountDisplayName,
  loginCommandRpc,
  type AccountView,
  type AccountsPayload,
  type QuotaWindow,
  type RunningInstanceView,
} from "../shared/accounts.js";
import { accountsSettings } from "../shared/settings.js";
import {
  activeAccount,
  ageText,
  displayPct,
  shortReset,
  useAccountsQuery,
  useAddAccount,
  useRefreshAccounts,
  useSwitchAccount,
  windowTone,
  type QuotaDisplay,
} from "./accounts";

function Segmented({
  value,
  onChange,
  theme,
}: {
  value: QuotaDisplay;
  onChange: (next: QuotaDisplay) => void;
  theme: PluginScreenProps["theme"];
}) {
  const options: { id: QuotaDisplay; label: string }[] = [
    { id: "used", label: "已用" },
    { id: "remaining", label: "剩余" },
  ];
  return (
    <View
      style={{
        flexDirection: "row",
        padding: 2,
        borderRadius: 9,
        backgroundColor: theme.colors.surface2,
      }}
    >
      {options.map((option) => {
        const selected = option.id === value;
        return (
          <Pressable
            key={option.id}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            accessibilityLabel={selected ? `${option.label}额度` : `切换到${option.label}额度`}
            onPress={() => onChange(option.id)}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 4,
              borderRadius: 7,
              backgroundColor: selected ? theme.colors.surface0 : "transparent",
            }}
          >
            <Text
              style={{
                color: selected ? theme.colors.foreground : theme.colors.foregroundMuted,
                fontSize: 11,
                fontWeight: selected ? "600" : "400",
              }}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function WindowRow({
  window,
  mode,
  theme,
}: {
  window: QuotaWindow;
  mode: QuotaDisplay;
  theme: PluginScreenProps["theme"];
}) {
  const pct = displayPct(window, mode);
  const width = pct === null ? 0 : Math.min(100, Math.max(0, pct));
  const color = window.disabled ? theme.colors.border : windowTone(window, theme.colors);
  const reset = window.disabled ? "" : shortReset(window.resetsAt);
  return (
    <View style={{ gap: 3 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text style={{ width: 18, color: theme.colors.foregroundMuted, fontSize: 10 }}>
          {window.id === "5h" ? "5h" : "7d"}
        </Text>
        <View
          style={{
            flex: 1,
            height: 4,
            borderRadius: 2,
            backgroundColor: theme.colors.surface2,
            overflow: "hidden",
          }}
        >
          <View
            style={{
              height: 4,
              width: window.disabled ? 0 : `${width}%`,
              borderRadius: 2,
              backgroundColor: color,
            }}
          />
        </View>
        <Text
          numberOfLines={1}
          style={{
            color: window.disabled ? theme.colors.foregroundMuted : color,
            fontSize: 10,
            fontVariant: ["tabular-nums"],
          }}
        >
          {window.disabled ? "—" : `${pct ?? "?"}%${reset === "" ? "" : ` · ${reset}`}`}
        </Text>
      </View>
    </View>
  );
}

function AccountCard({
  account,
  theme,
  compact,
  mode,
  switching,
  onSwitch,
}: {
  account: AccountView;
  theme: PluginScreenProps["theme"];
  compact: boolean;
  mode: QuotaDisplay;
  switching: boolean;
  onSwitch: (account: AccountView) => void;
}) {
  const name = accountDisplayName(account);
  const initial = name.charAt(0).toUpperCase();
  const statusText =
    account.usageStatus === "ok"
      ? null
      : account.usageError ?? (account.usageStatus === "expired" ? "登录已过期" : "额度不可用");

  return (
    <View
      style={{
        borderRadius: 16,
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: account.active ? theme.colors.accent : "transparent",
        padding: 12,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <View
          style={{
            width: 34,
            height: 34,
            borderRadius: 17,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: account.active ? theme.colors.accent : theme.colors.surface2,
          }}
        >
          <Text
            style={{
              color: account.active ? theme.colors.accentForeground : theme.colors.foreground,
              fontSize: 14,
              fontWeight: "600",
            }}
          >
            {initial}
          </Text>
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text
              numberOfLines={1}
              style={{ color: theme.colors.foreground, fontSize: 15, fontWeight: "600" }}
            >
              {name}
            </Text>
            {account.active ? (
              <View
                style={{
                  paddingHorizontal: 6,
                  paddingVertical: 1,
                  borderRadius: 5,
                  backgroundColor: theme.colors.accent,
                }}
              >
                <Text style={{ color: theme.colors.accentForeground, fontSize: 9, fontWeight: "600" }}>
                  当前
                </Text>
              </View>
            ) : null}
            {account.disabled ? (
              <Text style={{ color: theme.colors.statusWarning, fontSize: 10 }}>停用</Text>
            ) : null}
          </View>
          <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>
            {account.email}
          </Text>
        </View>
        {account.active ? (
          <Icon name="Check" size={16} color={theme.colors.statusSuccess} />
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`切换到 ${name}`}
            disabled={switching}
            onPress={() => onSwitch(account)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 999,
              backgroundColor: theme.colors.surface2,
              opacity: switching ? 0.5 : 1,
            }}
          >
            <Icon name="ArrowLeftRight" size={12} color={theme.colors.foreground} />
            <Text style={{ color: theme.colors.foreground, fontSize: 11, fontWeight: "500" }}>
              {switching ? "切换中" : "切换"}
            </Text>
          </Pressable>
        )}
      </View>

      {account.pools.length > 0 ? (
        <View style={{ flexDirection: compact ? "column" : "row", gap: compact ? 10 : 14 }}>
          {account.pools.map((pool) => (
            <View key={pool.id} style={{ flex: 1, gap: 5 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, fontWeight: "600" }}>
                {pool.label}
              </Text>
              {pool.windows.map((window) => (
                <WindowRow key={window.id} window={window} mode={mode} theme={theme} />
              ))}
            </View>
          ))}
        </View>
      ) : null}

      {statusText !== null ? (
        <Text style={{ color: theme.colors.statusWarning, fontSize: 10 }}>{statusText}</Text>
      ) : null}

      {!account.active && account.checkedAt !== null ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 9 }}>
          更新于 {ageText(account.checkedAt)}
        </Text>
      ) : null}
    </View>
  );
}

function InstanceRow({
  instance,
  theme,
}: {
  instance: RunningInstanceView;
  theme: PluginScreenProps["theme"];
}) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <View
        style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: theme.colors.statusSuccess }}
      />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>{instance.mode}</Text>
      <Text
        numberOfLines={1}
        style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: 10 }}
      >
        {instance.cwd}
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10 }}>
        {instance.accountNumber === null ? "未知" : `#${instance.accountNumber}`}
      </Text>
    </View>
  );
}

export function AccountsScreen({ theme, layout }: PluginScreenProps) {
  const toast = useToast();
  const paseo = usePaseo();
  const workspaces = useWorkspaces();
  const loginCommand = useRpc(loginCommandRpc);
  const accounts = useAccountsQuery();
  const refresh = useRefreshAccounts();
  const switcher = useSwitchAccount();
  const addAccount = useAddAccount();
  const settings = useSettings(accountsSettings);
  const [pendingNumber, setPendingNumber] = useState<number | null>(null);
  const [openingLogin, setOpeningLogin] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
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

  const payload: AccountsPayload | undefined = accounts.data;
  const current = activeAccount(payload);

  const styles = useMemo(
    () => ({
      screen: { flex: 1, backgroundColor: theme.colors.surface0 },
      header: {
        paddingHorizontal: layout.compact ? 16 : 24,
        paddingTop: layout.compact ? 12 : 18,
        paddingBottom: 10,
        gap: 8,
      },
      titleRow: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 10,
      },
      title: {
        color: theme.colors.foreground,
        fontSize: theme.fontSize?.xl ?? (layout.compact ? 20 : 24),
        fontWeight: "700" as const,
        letterSpacing: -0.3,
      },
      subtitle: { color: theme.colors.foregroundMuted, fontSize: 11 },
      body: {
        paddingHorizontal: layout.compact ? 16 : 24,
        paddingBottom: 28,
        gap: 10,
      },
      iconButton: {
        width: 30,
        height: 30,
        borderRadius: 15,
        alignItems: "center" as const,
        justifyContent: "center" as const,
        backgroundColor: theme.colors.surface1,
        opacity: refresh.isPending ? 0.5 : 1,
      },
      controls: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8 },
      section: {
        borderRadius: 16,
        backgroundColor: theme.colors.surface1,
        padding: 12,
        gap: 8,
      },
      sectionTitle: { color: theme.colors.foreground, fontSize: 12, fontWeight: "600" as const },
      hint: { color: theme.colors.foregroundMuted, fontSize: 10, lineHeight: 15 },
      addButton: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 5,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 999,
        backgroundColor: theme.colors.accent,
        opacity: openingLogin ? 0.5 : 1,
      },
      outlineButton: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 5,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 999,
        backgroundColor: theme.colors.surface2,
        opacity: addAccount.isPending ? 0.5 : 1,
      },
    }),
    [theme, layout.compact, refresh.isPending, openingLogin, addAccount.isPending],
  );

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

  const refreshCurrent = () =>
    refresh.mutate(undefined, {
      onSuccess: () =>
        toast.show(`额度已刷新 · ${new Date().toLocaleTimeString()}`, { variant: "success" }),
      onError: (error) => toast.error(error instanceof Error ? error.message : "刷新失败。"),
    });

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <View style={{ minWidth: 0, flexShrink: 1 }}>
            <Text style={styles.title}>Antigravity 账号</Text>
            <Text numberOfLines={1} style={styles.subtitle}>
              {current === null ? "未检测到 aswap 账号" : `当前 ${accountDisplayName(current)}`}
              {payload?.runningInstances.length
                ? ` · ${payload.runningInstances.length} 个 agy 会话`
                : ""}
            </Text>
          </View>
          <View style={styles.controls}>
            <Segmented value={mode} onChange={changeMode} theme={theme} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="刷新当前额度"
              disabled={refresh.isPending}
              onPress={refreshCurrent}
              style={styles.iconButton}
            >
              <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            </Pressable>
          </View>
        </View>
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.body}>
        {accounts.isPending ? <Text style={styles.hint}>读取缓存…</Text> : null}
        {accounts.isError ? (
          <Text style={{ color: theme.colors.statusDanger, fontSize: 11 }}>
            {accounts.error instanceof Error ? accounts.error.message : "读取账号失败。"}
          </Text>
        ) : null}
        {payload?.available === false ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>未找到 aswap</Text>
            <Text style={styles.hint}>
              {payload.installHint ?? "安装 antigravity-swap 后即可在 Paseo 内切换账号。"}
            </Text>
          </View>
        ) : null}
        {payload?.error ? (
          <Text style={{ color: theme.colors.statusDanger, fontSize: 11 }}>{payload.error}</Text>
        ) : null}

        {payload?.accounts.map((account) => (
          <AccountCard
            key={account.number}
            account={account}
            theme={theme}
            compact={layout.compact}
            mode={mode}
            switching={pendingNumber === account.number}
            onSwitch={onSwitch}
          />
        ))}

        {payload !== undefined && payload.runningInstances.length > 0 ? (
          <View style={styles.section}>
            <Text style={styles.sectionTitle}>正在运行的 agy 会话</Text>
            {payload.runningInstances.slice(0, 4).map((instance) => (
              <InstanceRow key={instance.pid} instance={instance} theme={theme} />
            ))}
            {payload.runningInstances.length > 4 ? (
              <Text style={styles.hint}>还有 {payload.runningInstances.length - 4} 个会话…</Text>
            ) : null}
          </View>
        ) : null}

        {showAdd ? (
          <View style={styles.section}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Text style={styles.sectionTitle}>添加账号</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="收起添加账号"
                onPress={() => setShowAdd(false)}
              >
                <Icon name="ChevronUp" size={16} color={theme.colors.foregroundMuted} />
              </Pressable>
            </View>
            <Text style={styles.hint}>
              先在终端完成 Google 授权，再把当前 agy 登录保存到 aswap。
            </Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="登录新的 Google 账号"
                disabled={openingLogin}
                onPress={() => {
                  void openLogin();
                }}
                style={styles.addButton}
              >
                <Icon name="LogIn" size={12} color={theme.colors.accentForeground} />
                <Text style={{ color: theme.colors.accentForeground, fontSize: 11, fontWeight: "600" }}>
                  {openingLogin ? "打开中…" : "登录新账号"}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="保存当前 agy 登录"
                disabled={addAccount.isPending}
                onPress={saveAccount}
                style={styles.outlineButton}
              >
                <Icon name="Save" size={12} color={theme.colors.foreground} />
                <Text style={{ color: theme.colors.foreground, fontSize: 11 }}>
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
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 5,
              paddingVertical: 9,
            }}
          >
            <Icon name="Plus" size={13} color={theme.colors.foregroundMuted} />
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>添加账号</Text>
          </Pressable>
        )}

        <Text style={[styles.hint, { textAlign: "center" }]}>
          {mode === "used" ? "显示已用额度" : "显示剩余额度"} · 数据有缓存，点右上角刷新当前账号
        </Text>
      </ScrollView>
    </View>
  );
}
