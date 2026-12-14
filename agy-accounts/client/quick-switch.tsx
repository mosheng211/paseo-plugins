import type { PluginPopoverProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { accountDisplayName, type AccountView } from "../shared/accounts.js";
import {
  primaryText,
  primaryWindow,
  useAccountsQuery,
  useQuotaDisplay,
  useSwitchAccount,
  windowTone,
} from "./accounts";

function Row({
  account,
  theme,
  mode,
  pending,
  onSwitch,
}: {
  account: AccountView;
  theme: PluginPopoverProps["theme"];
  mode: "used" | "remaining";
  pending: boolean;
  onSwitch: (account: AccountView) => void;
}) {
  const name = accountDisplayName(account);
  const headline = primaryWindow(account);
  const tone = headline === null ? theme.colors.foregroundMuted : windowTone(headline, theme.colors);
  const summary = primaryText(account, mode);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={account.active ? `${name}（当前）` : `切换到 ${name}`}
      disabled={account.active || pending}
      onPress={() => onSwitch(account)}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingVertical: 8,
        paddingHorizontal: 10,
        borderRadius: 8,
        backgroundColor: account.active ? theme.colors.surface2 : "transparent",
      }}
    >
      <View
        style={{
          width: 18,
          height: 18,
          borderRadius: 9,
          alignItems: "center",
          justifyContent: "center",
          borderWidth: 1,
          borderColor: account.active ? theme.colors.statusSuccess : theme.colors.border,
        }}
      >
        {account.active ? <Icon name="Check" size={12} color={theme.colors.statusSuccess} /> : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14 }}>
          {name}
        </Text>
        <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>
          {account.email}
        </Text>
        {account.active && account.usageStatus !== "ok" && account.usageError !== null ? (
          <Text numberOfLines={1} style={{ color: theme.colors.statusWarning, fontSize: theme.fontSize?.sm ?? 12 }}>
            {account.usageError}
          </Text>
        ) : null}
      </View>
      <Text style={{ color: tone, fontSize: theme.fontSize?.sm ?? 12 }}>{summary}</Text>
      {pending ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>…</Text>
      ) : null}
    </Pressable>
  );
}

export function QuickSwitchPopover({ theme, openScreen, close }: PluginPopoverProps) {
  const toast = useToast();
  const accounts = useAccountsQuery(false);
  const switcher = useSwitchAccount();
  const mode = useQuotaDisplay();

  const onSwitch = (account: AccountView) => {
    switcher.mutate(account.number, {
      onSuccess: (result) => {
        if (result.ok) {
          toast.show(result.message, { variant: "success" });
          close();
        } else {
          toast.error(result.message);
        }
      },
      onError: (error) => toast.error(error instanceof Error ? error.message : "切换账号失败。"),
    });
  };

  const payload = accounts.data;

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 }}>
      <View style={{ paddingHorizontal: 12, paddingTop: 12, paddingBottom: 6, gap: 2 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.lg ?? 16, fontWeight: "600" }}>
          Antigravity 账号
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>
          {payload === undefined
            ? "读取中…"
            : payload.available
              ? "点选账号即可切换 agy 的默认登录。"
              : payload.installHint ?? "未找到 aswap。"}
        </Text>
      </View>
      <View style={{ flex: 1, minHeight: 0 }}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 6, paddingBottom: 8 }}>
          {payload?.accounts.map((account) => (
            <Row
              key={account.number}
              account={account}
              theme={theme}
              mode={mode}
              pending={switcher.isPending && switcher.variables === account.number}
              onSwitch={onSwitch}
            />
          ))}
          {accounts.isError ? (
            <Text
              style={{
                color: theme.colors.statusDanger,
                fontSize: theme.fontSize?.sm ?? 12,
                padding: 10,
              }}
            >
              {accounts.error instanceof Error ? accounts.error.message : "读取账号失败。"}
            </Text>
          ) : null}
        </ScrollView>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="打开账号与额度页面"
        onPress={() => {
          close();
          openScreen({ screenId: "accounts" });
        }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 6,
          margin: 10,
          paddingVertical: 8,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.border,
        }}
      >
        <Icon name="Users" size={13} color={theme.colors.foreground} />
        <Text style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.sm ?? 12 }}>查看全部额度</Text>
      </Pressable>
    </View>
  );
}
