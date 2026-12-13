import type {
  PluginClientContext,
  PluginComposerPillItemProps,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { AccountsScreen } from "./client/accounts-screen";
import {
  activeAccount,
  primaryText,
  shortLabel,
  useAccountsQuery,
  useQuotaDisplay,
} from "./client/accounts";
import { QuickSwitchPopover } from "./client/quick-switch";
import { AccountsSidebarItem } from "./client/sidebar-item";

function AccountsPill({ openPopover }: PluginComposerPillItemProps) {
  const accounts = useAccountsQuery(false);
  const mode = useQuotaDisplay();
  const current = activeAccount(accounts.data);
  const summary = primaryText(current, mode);
  const label = summary === "" ? "agy 账号" : `${shortLabel(current)} · ${summary}`;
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
    stopScreen();
  };
}
