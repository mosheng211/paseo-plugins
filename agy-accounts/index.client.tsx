import { useSettings } from "@getpaseo/plugin/client";
import type {
  PluginClientContext,
  PluginComposerPillItemProps,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { AccountsScreen } from "./client/accounts-screen";
import { SettingsScreen } from "./client/settings-screen";
import {
  activeAccount,
  primaryText,
  shortLabel,
  useAccountsQuery,
  useAutoRefresh,
  useQuotaDisplay,
} from "./client/accounts";
import { QuickSwitchPopover } from "./client/quick-switch";
import { AccountsSidebarItem } from "./client/sidebar-item";
import { accountsSettings, DEFAULT_REFRESH_INTERVAL_MINUTES } from "./shared/settings.js";

function AccountsPill({ openPopover }: PluginComposerPillItemProps) {
  const accounts = useAccountsQuery(false);
  const mode = useQuotaDisplay();
  const settings = useSettings(accountsSettings);
  const refreshIntervalMinutes =
    settings.status === "ready"
      ? (settings.values.refreshIntervalMinutes ?? DEFAULT_REFRESH_INTERVAL_MINUTES)
      : DEFAULT_REFRESH_INTERVAL_MINUTES;
  useAutoRefresh(refreshIntervalMinutes);
  const current = activeAccount(accounts.data);
  const summary = primaryText(current, mode);
  const label =
    summary === "" ? "agy 账号" : `${shortLabel(current)} · ${summary.replace(" ", "")}`;
  return (
    <ComposerPill
      icon="ArrowLeftRight"
      label={label}
      title="切换 Antigravity 账号并查看额度"
      onPress={() => openPopover(QuickSwitchPopover)}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  const stopScreen = client.addScreen({
    id: "accounts",
    title: "Antigravity 账号",
    Component: AccountsScreen,
  });
  const stopSettings = client.addScreen({
    id: "settings",
    title: "设置",
    Component: SettingsScreen,
  });
  const stopSidebar = client.addSidebarHeaderItem({
    id: "accounts",
    title: "Antigravity 账号",
    Component: AccountsSidebarItem,
  });
  const stopCommand = client.addCommandCenterItem({
    id: "open-agy-accounts",
    title: "Antigravity 账号与额度",
    icon: "ArrowLeftRight",
    keywords: ["agy", "aswap", "antigravity", "account", "quota", "账号", "额度"],
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "accounts" });
    },
  });
  const stopPill = client.addComposerPillItem({
    id: "agy-account",
    title: "Antigravity 账号",
    Component: AccountsPill,
  });
  return () => {
    stopPill();
    stopCommand();
    stopSidebar();
    stopSettings();
    stopScreen();
  };
}
